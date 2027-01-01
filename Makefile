SHELL := /bin/sh
NODE_IMAGE := node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f

.PHONY: init up open down check check-fast logs

init:
	@sh scripts/init-env.sh "$(NODE_IMAGE)"

up:
	docker compose up --build --wait

open:
	@sh scripts/open-browser.sh

down:
	docker compose down

check:
	sh scripts/check.sh

check-fast:
	sh scripts/check.sh --fast

logs:
	docker compose logs --tail=80 --follow
