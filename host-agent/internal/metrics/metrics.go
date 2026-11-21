// Package metrics samples the Mac the agent runs on. Everything is read with
// tools that ship with macOS, so the agent needs no cgo, no new dependency,
// and no elevated privileges.
package metrics

import (
	"context"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const samplingTimeout = 10 * time.Second

// Runner executes one read-only system command.
type Runner interface {
	Output(ctx context.Context, name string, args ...string) ([]byte, error)
}

// ExecRunner runs the command with the agent's own privileges.
type ExecRunner struct{}

func (ExecRunner) Output(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).Output()
}

// Snapshot is one reading of host CPU, memory and GPU load. Numeric fields
// that could not be read are null rather than zero, because 0% GPU use is a
// real value.
type Snapshot struct {
	CPU    CPU    `json:"cpu"`
	Memory Memory `json:"memory"`
	GPU    GPU    `json:"gpu"`
}

type CPU struct {
	UsagePercent *float64  `json:"usage_percent"`
	LoadAverage  []float64 `json:"load_average,omitempty"`
}

type Memory struct {
	TotalBytes     *int64  `json:"total_bytes"`
	AvailableBytes *int64  `json:"available_bytes"`
	SwapUsedBytes  *int64  `json:"swap_used_bytes"`
	Pressure       *string `json:"pressure,omitempty"`
}

type GPU struct {
	Model              string   `json:"model,omitempty"`
	UtilizationPercent *float64 `json:"utilization_percent"`
	MemoryUsedBytes    *int64   `json:"memory_used_bytes"`
}

var (
	loadPattern            = regexp.MustCompile(`Load Avg:\s*([0-9.]+),\s*([0-9.]+),\s*([0-9.]+)`)
	cpuPattern             = regexp.MustCompile(`CPU usage:\s*([0-9.]+)% user,\s*([0-9.]+)% sys,\s*([0-9.]+)% idle`)
	swapPattern            = regexp.MustCompile(`used = ([0-9.]+)([BKMGTP])`)
	pageSizePattern        = regexp.MustCompile(`page size of ([0-9]+) bytes`)
	freePagePattern        = regexp.MustCompile(`Pages free:\s+([0-9]+)\.`)
	inactivePagePattern    = regexp.MustCompile(`Pages inactive:\s+([0-9]+)\.`)
	speculativePagePattern = regexp.MustCompile(`Pages speculative:\s+([0-9]+)\.`)
	utilPattern            = regexp.MustCompile(`"Device Utilization %"=([0-9]+)`)
	gpuMemPattern          = regexp.MustCompile(`"In use system memory"=([0-9]+)`)
	gpuNamePattern         = regexp.MustCompile(`"model" = "([^"]+)"`)
)

// Sampler caches one reading for TTL so polling from the Panel does not start
// a fresh `top` sample on every request.
type Sampler struct {
	Runner Runner
	TTL    time.Duration
	Now    func() time.Time

	mu     sync.Mutex
	cached *Snapshot
	taken  time.Time
}

func NewSampler() *Sampler {
	return &Sampler{Runner: ExecRunner{}, TTL: 5 * time.Second}
}

func (s *Sampler) Sample(ctx context.Context) Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()
	if s.cached != nil && now.Sub(s.taken) < s.TTL {
		return *s.cached
	}

	snapshot := s.sample(ctx)
	s.cached = &snapshot
	s.taken = now

	return snapshot
}

func (s *Sampler) sample(ctx context.Context) Snapshot {
	ctx, cancel := context.WithTimeout(ctx, samplingTimeout)
	defer cancel()

	snapshot := Snapshot{}

	if output, err := s.runner().Output(ctx, "/usr/bin/top", "-l", "2", "-n", "0", "-s", "1"); err == nil {
		text := string(output)

		if load := parseLoadAverage(text); len(load) == 3 {
			snapshot.CPU.LoadAverage = load
		}
		snapshot.CPU.UsagePercent = parseCPUUsage(text)
	}

	if output, err := s.runner().Output(ctx, "/usr/sbin/sysctl", "-n", "hw.memsize", "vm.swapusage"); err == nil {
		applySysctl(&snapshot, string(output))
	}

	if output, err := s.runner().Output(ctx, "/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"); err == nil {
		if level, err := strconv.Atoi(strings.TrimSpace(string(output))); err == nil {
			snapshot.Memory.Pressure = pressureLevel(level)
		}
	}

	if output, err := s.runner().Output(ctx, "/usr/bin/vm_stat"); err == nil {
		applyVMStat(&snapshot, string(output))
	}

	if output, err := s.runner().Output(ctx, "/usr/sbin/ioreg", "-r", "-c", "IOAccelerator", "-l"); err == nil {
		applyAccelerator(&snapshot, string(output))
	}

	return snapshot
}

func (s *Sampler) runner() Runner {
	if s.Runner != nil {
		return s.Runner
	}

	return ExecRunner{}
}

func (s *Sampler) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}

	return time.Now()
}

func applySysctl(snapshot *Snapshot, output string) {
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)

		switch {
		case line == "":
			continue
		case strings.Contains(line, "used ="):
			if match := swapPattern.FindStringSubmatch(line); match != nil {
				snapshot.Memory.SwapUsedBytes = sizeBytes(match[1], match[2])
			}
		default:
			if value, err := strconv.ParseInt(line, 10, 64); err == nil && snapshot.Memory.TotalBytes == nil && value > 0 {
				snapshot.Memory.TotalBytes = &value
			}
		}
	}
}

// applyVMStat treats free, inactive and speculative pages as available, which
// matches what macOS can hand out without compressing or swapping. Raw used
// percent counts cache and reads as pressure when there is none.
func applyVMStat(snapshot *Snapshot, output string) {
	size := 0
	if match := pageSizePattern.FindStringSubmatch(output); match != nil {
		if parsed, err := strconv.Atoi(match[1]); err == nil && parsed > 0 {
			size = parsed
		}
	}
	if size == 0 {
		return
	}

	pages := int64(0)
	for _, pattern := range []*regexp.Regexp{freePagePattern, inactivePagePattern, speculativePagePattern} {
		match := pattern.FindStringSubmatch(output)
		if match == nil {
			continue
		}
		parsed, err := strconv.ParseInt(match[1], 10, 64)
		if err == nil && parsed > 0 {
			pages += parsed
		}
	}
	if pages == 0 {
		return
	}

	available := pages * int64(size)
	snapshot.Memory.AvailableBytes = &available
}

func pressureLevel(level int) *string {
	name := ""
	switch {
	case level == 1:
		name = "normal"
	case level == 2:
		name = "warning"
	case level >= 4:
		name = "critical"
	default:
		return nil
	}

	return &name
}

func applyAccelerator(snapshot *Snapshot, output string) {
	if match := gpuNamePattern.FindStringSubmatch(output); match != nil {
		snapshot.GPU.Model = strings.TrimSpace(match[1])
	}
	if match := utilPattern.FindStringSubmatch(output); match != nil {
		if value, err := strconv.ParseFloat(match[1], 64); err == nil {
			percent := round1(value)
			snapshot.GPU.UtilizationPercent = &percent
		}
	}
	if match := gpuMemPattern.FindStringSubmatch(output); match != nil {
		if value, err := strconv.ParseInt(match[1], 10, 64); err == nil {
			snapshot.GPU.MemoryUsedBytes = &value
		}
	}
}

func parseLoadAverage(output string) []float64 {
	match := lastMatch(loadPattern, output)
	if match == nil {
		return nil
	}

	load := make([]float64, 0, 3)
	for _, value := range match[1:] {
		parsed, err := strconv.ParseFloat(value, 64)
		if err != nil {
			return nil
		}
		load = append(load, parsed)
	}

	return load
}

func parseCPUUsage(output string) *float64 {
	match := lastMatch(cpuPattern, output)
	if match == nil {
		return nil
	}

	idle, err := strconv.ParseFloat(match[3], 64)
	if err != nil {
		return nil
	}

	percent := round1(100 - idle)

	return &percent
}

func lastMatch(pattern *regexp.Regexp, output string) []string {
	matches := pattern.FindAllStringSubmatch(output, -1)
	if len(matches) == 0 {
		return nil
	}

	return matches[len(matches)-1]
}

func sizeBytes(value, unit string) *int64 {
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return nil
	}

	multiplier := float64(1)
	switch strings.ToUpper(unit) {
	case "K":
		multiplier = 1024
	case "M":
		multiplier = 1024 * 1024
	case "G":
		multiplier = 1024 * 1024 * 1024
	case "T":
		multiplier = 1024 * 1024 * 1024 * 1024
	case "P":
		multiplier = 1024 * 1024 * 1024 * 1024 * 1024
	}

	result := int64(parsed * multiplier)

	return &result
}

func round1(value float64) float64 {
	return float64(int64(value*10+0.5)) / 10
}
