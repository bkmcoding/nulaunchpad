package inventory

import (
	"context"
	"math"
	"strconv"
	"strings"
	"time"
)

const estimateCommandTimeout = 20 * time.Second

// Estimate is LM Studio's own resource estimate for one model and context.
// It comes from `lms load --estimate-only`; the model is never loaded.
type Estimate struct {
	Model            string `json:"model"`
	ContextLength    *int64 `json:"context_length,omitempty"`
	GPUMemoryBytes   *int64 `json:"gpu_memory_bytes,omitempty"`
	TotalMemoryBytes int64  `json:"total_memory_bytes"`
	Confidence       string `json:"confidence,omitempty"`
	Message          string `json:"message,omitempty"`
}

var estimateUnits = map[string]float64{
	"B":   1,
	"KB":  1e3,
	"KIB": 1 << 10,
	"MB":  1e6,
	"MIB": 1 << 20,
	"GB":  1e9,
	"GIB": 1 << 30,
	"TB":  1e12,
	"TIB": 1 << 40,
}

// Estimate asks the LM Studio CLI for its resource estimate. The CLI writes
// its result to stderr, so both streams are read. A non-empty message explains
// why no estimate is available.
func (s Source) Estimate(ctx context.Context, model string, contextLength *int64) (Estimate, string) {
	model = Identifier(model)
	if model == "" {
		return Estimate{}, "The model identifier is not valid."
	}

	binary, ok := s.lmsBinary()
	if !ok || s.Commands == nil {
		return Estimate{}, "The LM Studio CLI is unavailable, so no memory estimate can be made."
	}

	ctx, cancel := context.WithTimeout(ctx, estimateCommandTimeout)
	defer cancel()

	args := []string{"load", "--estimate-only", "--yes"}
	if contextLength != nil {
		args = append(args, "--context-length", strconv.FormatInt(*contextLength, 10))
	}
	args = append(args, model)

	output, err := s.Commands.CombinedOutput(ctx, binary, args...)
	if err != nil {
		return Estimate{}, "LM Studio could not produce a memory estimate for that model."
	}

	return parseEstimate(model, output, contextLength)
}

func parseEstimate(model string, output []byte, requested *int64) (Estimate, string) {
	estimate := Estimate{Model: model, ContextLength: requested}
	var totalBytes int64

	for _, line := range strings.Split(string(output), "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), ":")
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)

		switch strings.TrimSpace(key) {
		case "Context Length":
			if tokens, err := strconv.ParseInt(strings.ReplaceAll(value, ",", ""), 10, 64); err == nil && tokens > 0 {
				estimate.ContextLength = &tokens
			}
		case "Estimated GPU Memory":
			estimate.GPUMemoryBytes = estimateBytes(value)
		case "Estimated Total Memory":
			if bytes := estimateBytes(value); bytes != nil {
				totalBytes = *bytes
			}
		case "Confidence":
			estimate.Confidence = value
		case "Estimate":
			estimate.Message = value
		}
	}

	if totalBytes <= 0 {
		return Estimate{}, "LM Studio did not return a memory estimate for that model."
	}
	estimate.TotalMemoryBytes = totalBytes

	return estimate, ""
}

func estimateBytes(value string) *int64 {
	fields := strings.Fields(strings.ReplaceAll(value, ",", ""))
	if len(fields) != 2 {
		return nil
	}

	amount, err := strconv.ParseFloat(fields[0], 64)
	if err != nil || amount <= 0 {
		return nil
	}
	multiplier, ok := estimateUnits[strings.ToUpper(fields[1])]
	if !ok {
		return nil
	}

	bytes := int64(math.Round(amount * multiplier))
	if bytes <= 0 {
		return nil
	}

	return &bytes
}
