.PHONY: build typecheck test coverage release-bootstrap release-dry-run release-apply demo clean

build:
	npm run build

typecheck:
	npx tsc --noEmit

test:
	npm test

coverage:
	npm run test:coverage

release-bootstrap: build
	node scripts/release.mjs --bootstrap

release-dry-run: build
	node scripts/release.mjs --dry-run

release-apply: build
	node scripts/release.mjs --apply

test-watch:
	npx vitest

demo:
	npx tsx use-cases/flight-booking.ts

demo-linkedin:
	npx tsx use-cases/linkedin-job-scraper.ts

demo-greenhouse:
	npx tsx use-cases/greenhouse-job-scraper.ts

demo-omlx:
	npx tsx use-cases/omlx-agent.ts

clean:
	rm -rf dist/
