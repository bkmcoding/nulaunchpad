GO ?= go

.PHONY: test vet package smoke

test:
	$(GO) test ./...

vet:
	$(GO) vet ./...

package:
	./packaging/build-agent.sh

smoke:
	./packaging/test-agent.sh
