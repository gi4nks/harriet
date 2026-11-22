.PHONY: build typecheck test coverage commits-check release-notes release-bootstrap release-dry-run release-apply clean

build:
	npm run build

typecheck:
	npx tsc --noEmit

test:
	npm test

coverage:
	npm run test:coverage

commits-check: build
	node scripts/check-commits.mjs

release-notes: build
	node scripts/release-notes.mjs

release-bootstrap: build
	node scripts/release.mjs --bootstrap

release-dry-run: build
	node scripts/release.mjs --dry-run

release-apply: build
	node scripts/release.mjs --apply

test-watch:
	npx vitest

clean:
	rm -rf dist/
