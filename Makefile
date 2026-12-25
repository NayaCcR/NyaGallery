BINARY := nyagallery
OUT_DIR := .runtime
VERSION ?= 1.1.0
LDFLAGS := -s -w -X main.appCLIVersion=$(VERSION)

.PHONY: web wasm build build-embed test vet clean

web:
	pnpm -C web install --frozen-lockfile
	pnpm -C web build

wasm:
	cd examples/plugins/tag-translator-wasm && GOOS=wasip1 GOARCH=wasm go build -o plugin.wasm .

build:
	CGO_ENABLED=0 go build -ldflags="$(LDFLAGS)" -o $(OUT_DIR)/$(BINARY) ./cmd/nyagallery

build-embed: web
	CGO_ENABLED=0 go build -tags embed_web -ldflags="$(LDFLAGS)" -o $(OUT_DIR)/$(BINARY) ./cmd/nyagallery

vet:
	CGO_ENABLED=0 go vet ./...

test:
	CGO_ENABLED=0 go test -v ./...

clean:
	rm -rf $(OUT_DIR) web/out
