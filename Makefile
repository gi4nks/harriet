.PHONY: build typecheck test demo clean

build:
	npx tsc
	chmod +x dist/cli/harriet.js

typecheck:
	npx tsc --noEmit

test:
	npx vitest run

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
