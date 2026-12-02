.PHONY: help version check build dev test lint fmt run install package clean \
	bump-patch bump-minor bump-major bump-auto release-dry-run \
	release-patch release-minor release-major release-auto

VERSION := $(shell grep -m1 '^version' Cargo.toml | sed -E 's/.*"([^"]+)".*/\1/')
OS      := $(shell uname -s | tr '[:upper:]' '[:lower:]')
ARCH    := $(shell uname -m)
PKG     := harriet-v$(VERSION)-$(OS)-$(ARCH)

help:
	@echo "Harriet v$(VERSION) — Available targets:"
	@echo "  make version          Print current Semantic Version"
	@echo "  make check            Run fmt + lint + test (full local CI check)"
	@echo "  make build            Compile release binary (target/release/harriet)"
	@echo "  make install          Build release binary and install to ~/.cargo/bin/harriet"
	@echo "  make package          Create dist/$(PKG).tar.gz + .sha256"
	@echo "  make test             Run unit and E2E tests (cargo test)"
	@echo "  make lint             Run clippy with -D warnings"
	@echo "  make fmt              Check formatting (cargo fmt --check)"
	@echo "  make dev              Run via cargo run"
	@echo "  make bump-patch       Bump Cargo.toml/Cargo.lock/CHANGELOG.md (patch, no commit)"
	@echo "  make bump-minor       Bump Cargo.toml/Cargo.lock/CHANGELOG.md (minor, no commit)"
	@echo "  make bump-major       Bump Cargo.toml/Cargo.lock/CHANGELOG.md (major, no commit)"
	@echo "  make bump-auto        Bump from Conventional Commits (no commit)"
	@echo "  make release-dry-run  Preview next SemVer bump from Conventional Commits"
	@echo "  make release-patch    Check + SemVer patch bump, commit & tag"
	@echo "  make release-minor    Check + SemVer minor bump, commit & tag"
	@echo "  make release-major    Check + SemVer major bump, commit & tag"
	@echo "  make release-auto     Check + SemVer bump from Conventional Commits, commit & tag"
	@echo "  make clean            Remove target/ and dist/"

version:
	@echo "$(VERSION)"

check: fmt lint test

build:
	cargo build --release

dev:
	cargo run --

test:
	cargo test

lint:
	cargo clippy --all-targets -- -D warnings

fmt:
	cargo fmt --check

run:
	cargo run --release --

install: build
	cargo install --path . --force

package: build
	@mkdir -p "dist/$(PKG)"
	@cp target/release/harriet README.md CHANGELOG.md "dist/$(PKG)/"
	@tar -czf "dist/$(PKG).tar.gz" -C dist "$(PKG)"
	@if command -v sha256sum >/dev/null 2>&1; then \
		sha256sum "dist/$(PKG).tar.gz" > "dist/$(PKG).tar.gz.sha256"; \
	else \
		shasum -a 256 "dist/$(PKG).tar.gz" > "dist/$(PKG).tar.gz.sha256"; \
	fi
	@echo "Packaged: dist/$(PKG).tar.gz"

clean:
	cargo clean
	rm -rf dist

bump-patch bump-minor bump-major bump-auto: bump-%:
	python3 scripts/bump-version.py $*

release-dry-run:
	python3 scripts/bump-version.py auto --dry-run

release-patch release-minor release-major release-auto: release-%: check
	python3 scripts/bump-version.py $*
	@ver=$$(grep -m1 '^version' Cargo.toml | sed -E 's/.*"([^"]+)".*/\1/'); \
	git add Cargo.toml Cargo.lock CHANGELOG.md && \
	git commit -m "chore(release): v$$ver" && \
	git tag "v$$ver" && \
	echo "Tagged v$$ver. Run: git push origin main --follow-tags"
