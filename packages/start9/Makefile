# StartOS 0.4.x package (TypeScript SDK + start-cli).
#
# Prereqs: Node.js/npm, start-cli, Docker. No sudo, and no docker buildx for the first two.
#
#   make x86-import   # build the image and pack nomoxcel-utxo_x86_64.s9pk (typical for sideload)
#   make test-image   # run that image on made-up data
#   make x86-pack     # pack only (the image must exist)
#   make x86          # build through docker buildx (needs docker-buildx-plugin)
#   make install      # install latest .s9pk to ~/.startos/config.yaml host
#
# Docs: https://docs.start9.com/packaging/0.4.0.x/

ARCHES := x86 arm

.PHONY: verify image-import test-image x86-import arm-import x86-pack arm-pack

# Build .s9pk using a pre-built local Docker image (after `make image-import`).
x86-import: check-deps image-import
	@chmod +x scripts/pack-local-image.sh
	@scripts/pack-local-image.sh x86_64

arm-import: check-deps image-import
	@chmod +x scripts/pack-local-image.sh
	@scripts/pack-local-image.sh aarch64

# Pack only (skip rootfs rebuild). Use when the image already exists locally.
x86-pack: check-deps
	@chmod +x scripts/pack-local-image.sh
	@scripts/pack-local-image.sh x86_64

arm-pack: check-deps
	@chmod +x scripts/pack-local-image.sh
	@scripts/pack-local-image.sh aarch64

image-import: check-deps
	@chmod +x scripts/build-image-import.sh scripts/build-artifacts.sh scripts/docker.sh
	@scripts/build-image-import.sh "start9/nomoxcel-utxo/main:local"
	@echo "Local Docker image ready."

verify: check-deps
	@test -f nomoxcel-utxo_x86_64.s9pk || (echo "Error: nomoxcel-utxo_x86_64.s9pk not found. Run: make x86-import or make x86-pack" && exit 1)
	start-cli s9pk inspect nomoxcel-utxo_x86_64.s9pk manifest >/dev/null
	@echo "OK: nomoxcel-utxo_x86_64.s9pk"

test-image:
	@scripts/test-image.sh "start9/nomoxcel-utxo/main:local"

include s9pk.mk

# Override s9pk.mk pack rules: start-cli needs Docker + tar2sqfs on PATH.
$(BASE_NAME).s9pk: $(INGREDIENTS) $(GIT_DEPS)
	@$(MAKE) --no-print-directory ingredients
	@echo "   Packing '$@'..."
	@chmod +x scripts/start-cli-docker.sh
	@scripts/start-cli-docker.sh s9pk pack --icon icon.svg -o $@

$(BASE_NAME)_%.s9pk: $(INGREDIENTS) $(GIT_DEPS)
	@$(MAKE) --no-print-directory ingredients
	@echo "   Packing '$@'..."
	@chmod +x scripts/start-cli-docker.sh
	@scripts/start-cli-docker.sh s9pk pack --icon icon.svg --arch=$* -o $@

check-deps:
	@command -v start-cli >/dev/null || \
		(echo "Error: start-cli not found. See packages/start9/README.md" && exit 1)
	@command -v npm >/dev/null || \
		(echo "Error: npm not found. Please install Node.js and npm." && exit 1)
	@command -v tar2sqfs >/dev/null && command -v mksquashfs >/dev/null || \
		(echo "Error: tar2sqfs/mksquashfs not found. Run: sudo apt install squashfs-tools squashfs-tools-ng" && exit 1)
	@chmod +x scripts/docker.sh scripts/start-cli-docker.sh
	@scripts/docker.sh info >/dev/null
