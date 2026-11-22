package inventory

import (
	"context"
	"strings"
	"testing"
)

func TestEstimateParsesLMStudioOutput(t *testing.T) {
	runner := &fakeCommandRunner{output: "Model: local-llm\n" +
		"Context Length: 32,768\n" +
		"Estimated GPU Memory:   1.00 GiB\n" +
		"Estimated Total Memory: 2.00 GiB\n" +
		"Confidence: LOW\n" +
		"\n" +
		"Estimate: This model may be loaded based on your resource guardrails settings.\n"}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}
	contextLength := int64(32768)

	estimate, message := source.Estimate(context.Background(), "local-llm", &contextLength)

	if message != "" {
		t.Fatalf("unexpected message: %s", message)
	}
	if estimate.TotalMemoryBytes != 2*(1<<30) || estimate.GPUMemoryBytes == nil || *estimate.GPUMemoryBytes != 1<<30 {
		t.Fatalf("unexpected memory: %#v", estimate)
	}
	if estimate.ContextLength == nil || *estimate.ContextLength != 32768 {
		t.Fatalf("unexpected context length: %#v", estimate.ContextLength)
	}
	if estimate.Confidence != "LOW" {
		t.Fatalf("unexpected confidence: %q", estimate.Confidence)
	}
	if !strings.Contains(estimate.Message, "guardrails") {
		t.Fatalf("unexpected estimate message: %q", estimate.Message)
	}
	if runner.name != source.LMSPath {
		t.Fatalf("command = %q, want %q", runner.name, source.LMSPath)
	}
	wantArgs := []string{"load", "--estimate-only", "--yes", "--context-length", "32768", "local-llm"}
	if strings.Join(runner.args, " ") != strings.Join(wantArgs, " ") {
		t.Fatalf("args = %#v, want %#v", runner.args, wantArgs)
	}
}

func TestEstimateOmitsTheContextFlagWhenUnset(t *testing.T) {
	runner := &fakeCommandRunner{output: "Estimated Total Memory: 1.00 GiB\nContext Length: 4,096\n"}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}

	estimate, message := source.Estimate(context.Background(), "local-llm", nil)

	if message != "" {
		t.Fatalf("unexpected message: %s", message)
	}
	for _, arg := range runner.args {
		if arg == "--context-length" {
			t.Fatalf("args = %#v, want no context flag", runner.args)
		}
	}
	if estimate.ContextLength == nil || *estimate.ContextLength != 4096 {
		t.Fatalf("unexpected context length: %#v", estimate.ContextLength)
	}
}

func TestEstimateOnlyReportsTheCLIContext(t *testing.T) {
	runner := &fakeCommandRunner{output: "Estimated Total Memory: 1.00 GiB\n"}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}
	contextLength := int64(32768)

	estimate, message := source.Estimate(context.Background(), "local-llm", &contextLength)

	if message != "" {
		t.Fatalf("unexpected message: %s", message)
	}
	if estimate.ContextLength != nil {
		t.Fatalf("context length = %v, want nil when the CLI omits it", *estimate.ContextLength)
	}
}

func TestEstimateExplainsAMissingResult(t *testing.T) {
	runner := &fakeCommandRunner{output: "Model: local-llm\nConfidence: LOW\n"}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}

	_, message := source.Estimate(context.Background(), "local-llm", nil)

	if message == "" {
		t.Fatal("expected a message when the CLI omits total memory")
	}
}

func TestEstimateExplainsAFailedCommand(t *testing.T) {
	runner := &fakeCommandRunner{err: context.DeadlineExceeded}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}

	_, message := source.Estimate(context.Background(), "local-llm", nil)

	if message == "" {
		t.Fatal("expected a message when the CLI fails")
	}
}

func TestEstimateNeedsTheCLI(t *testing.T) {
	source := Source{Commands: &fakeCommandRunner{}, LMSPath: t.TempDir()}

	_, message := source.Estimate(context.Background(), "local-llm", nil)

	if message == "" {
		t.Fatal("expected a message when the CLI is missing")
	}
}
