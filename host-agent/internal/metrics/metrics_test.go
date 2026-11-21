package metrics

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

type fakeRunner struct {
	outputs map[string]string
	calls   int
}

func (f *fakeRunner) Output(_ context.Context, name string, args ...string) ([]byte, error) {
	f.calls++
	if output, ok := f.outputs[name+" "+strings.Join(args, " ")]; ok {
		return []byte(output), nil
	}
	if output, ok := f.outputs[name]; ok {
		return []byte(output), nil
	}

	return nil, errors.New("command unavailable")
}

const topFixture = `Processes: 828 total
2026/11/21 00:36:53
Load Avg: 1.00, 2.00, 3.00
CPU usage: 5.0% user, 5.0% sys, 90.0% idle
PhysMem: 10G used (1G wired), 20G unused.

Processes: 828 total
2026/11/21 00:36:54
Load Avg: 3.15, 4.60, 3.80
CPU usage: 25.0% user, 21.49% sys, 53.50% idle
PhysMem: 56G used (2493M wired, 316M compressor), 7333M unused.
`

const sysctlFixture = `68719476736
total = 2048.00M  used = 123.25M  free = 1924.75M (encrypted)
`

const vmStatFixture = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   457666.
Pages active:                                1735105.
Pages inactive:                              1706872.
Pages speculative:                             29423.
Pages wired down:                             188586.
`

const ioregFixture = `    |   "PerformanceStatistics" = {"In use system memory (driver)"=0,"Device Utilization %"=18,"Renderer Utilization %"=18,"In use system memory"=393592832}
    |   "model" = "Apple M1 Max"
`

func TestParseTopUsesTheLastSample(t *testing.T) {
	load := parseLoadAverage(topFixture)
	if len(load) != 3 || load[0] != 3.15 || load[2] != 3.80 {
		t.Fatalf("unexpected load average: %v", load)
	}

	usage := parseCPUUsage(topFixture)
	if usage == nil || *usage != 46.5 {
		t.Fatalf("unexpected cpu usage: %v", usage)
	}

}

func TestSampleBuildsSnapshotFromSystemTools(t *testing.T) {
	runner := &fakeRunner{outputs: map[string]string{
		"/usr/bin/top":     topFixture,
		"/usr/sbin/sysctl": sysctlFixture,
		"/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level": "1\n",
		"/usr/bin/vm_stat": vmStatFixture,
		"/usr/sbin/ioreg":  ioregFixture,
	}}

	sampler := &Sampler{
		Runner: runner,
		TTL:    time.Minute,
		Now:    func() time.Time { return time.Unix(1763603600, 0) },
	}

	snapshot := sampler.Sample(context.Background())

	if snapshot.CPU.UsagePercent == nil || *snapshot.CPU.UsagePercent != 46.5 {
		t.Fatalf("unexpected cpu usage: %v", snapshot.CPU.UsagePercent)
	}
	if snapshot.Memory.TotalBytes == nil || *snapshot.Memory.TotalBytes != 68719476736 {
		t.Fatalf("unexpected total memory: %v", snapshot.Memory.TotalBytes)
	}
	if snapshot.Memory.AvailableBytes == nil || *snapshot.Memory.AvailableBytes != (457666+1706872+29423)*16384 {
		t.Fatalf("unexpected available memory: %v", snapshot.Memory.AvailableBytes)
	}
	if snapshot.Memory.Pressure == nil || *snapshot.Memory.Pressure != "normal" {
		t.Fatalf("unexpected memory pressure: %v", snapshot.Memory.Pressure)
	}
	if snapshot.Memory.SwapUsedBytes == nil || *snapshot.Memory.SwapUsedBytes == 0 {
		t.Fatalf("unexpected swap used: %v", snapshot.Memory.SwapUsedBytes)
	}
	if snapshot.GPU.UtilizationPercent == nil || *snapshot.GPU.UtilizationPercent != 18 {
		t.Fatalf("unexpected gpu utilization: %v", snapshot.GPU.UtilizationPercent)
	}
	if snapshot.GPU.MemoryUsedBytes == nil || *snapshot.GPU.MemoryUsedBytes != 393592832 {
		t.Fatalf("unexpected gpu memory: %v", snapshot.GPU.MemoryUsedBytes)
	}
}

func TestSampleCachesReadings(t *testing.T) {
	runner := &fakeRunner{outputs: map[string]string{
		"/usr/bin/top":     topFixture,
		"/usr/sbin/sysctl": sysctlFixture,
		"/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level": "1\n",
		"/usr/bin/vm_stat": vmStatFixture,
		"/usr/sbin/ioreg":  ioregFixture,
	}}
	now := time.Unix(1763603600, 0)

	sampler := &Sampler{
		Runner: runner,
		TTL:    5 * time.Second,
		Now:    func() time.Time { return now },
	}

	first := sampler.Sample(context.Background())
	calls := runner.calls
	second := sampler.Sample(context.Background())

	if runner.calls != calls {
		t.Fatalf("expected the second sample to reuse the cache, ran %d extra commands", runner.calls-calls)
	}
	if first.CPU.UsagePercent != second.CPU.UsagePercent {
		t.Fatal("expected the second sample to reuse the cached snapshot")
	}

	now = now.Add(6 * time.Second)
	sampler.Sample(context.Background())

	if runner.calls == calls {
		t.Fatal("expected an expired cache to sample again")
	}
}

func TestSampleLeavesUnreadableValuesNull(t *testing.T) {
	sampler := &Sampler{
		Runner: &fakeRunner{outputs: map[string]string{}},
		TTL:    time.Minute,
		Now:    func() time.Time { return time.Unix(1763603600, 0) },
	}

	snapshot := sampler.Sample(context.Background())

	if snapshot.CPU.UsagePercent != nil {
		t.Fatalf("expected null cpu usage, got %v", snapshot.CPU.UsagePercent)
	}
	if snapshot.GPU.UtilizationPercent != nil {
		t.Fatalf("expected null gpu utilization, got %v", snapshot.GPU.UtilizationPercent)
	}
	if snapshot.Memory.TotalBytes != nil {
		t.Fatalf("expected null total memory, got %v", snapshot.Memory.TotalBytes)
	}
	if snapshot.Memory.AvailableBytes != nil || snapshot.Memory.Pressure != nil {
		t.Fatalf("expected null available memory and pressure, got %v / %v", snapshot.Memory.AvailableBytes, snapshot.Memory.Pressure)
	}
}
