# pg-bus: `make` lists everything.
.DEFAULT_GOAL := help
SHELL := /bin/bash
VERSION := $(shell node -p "require('./package.json').version")
IMAGE := spidey52/pg-bus

.PHONY: help install dev typecheck test sdk image release-image release-sdk

help: ## this list
	@grep -hE '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "} {printf "  make %-14s %s\n", $$1, $$2}'

install: ## bun install
	bun install

dev: ## the API with --watch (DATABASE_URL from .env; run `bun run db:migrate` first)
	bun run dev

typecheck: ## tsc --noEmit
	bun run typecheck

test: ## builds the SDK, then every test (throwaway databases on DATABASE_URL's server; Bun and Node)
	bun run test

sdk: ## build the SDK package (sdk/dist)
	bun run sdk

image: ## build the server image for this machine: $(IMAGE):$(VERSION)
	docker build -t $(IMAGE):$(VERSION) -t $(IMAGE):latest .

release-image: ## build for amd64 + arm64 and PUSH to Docker Hub (needs docker login)
	docker buildx build --platform linux/amd64,linux/arm64 -t $(IMAGE):$(VERSION) -t $(IMAGE):latest --push .

release-sdk: sdk ## PUBLISH the SDK to npm (needs npm login)
	cd sdk && npm publish --access public
