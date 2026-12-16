#!/usr/bin/env bash
# Simulate registry responses. No credential or network access is needed.
set -euo pipefail
export IMAGE=ghcr.io/example/qq-mcp TAG=v0.3.0 GITHUB_SHA=abc123 GITHUB_RUN_ID=42
export GITHUB_REPOSITORY=example/qq-mcp GITHUB_STEP_SUMMARY=/dev/null
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export state="$dir/state" trace="$dir/trace"
export revision="$GITHUB_SHA" latest="$TAG" platform=arm64
gh() { echo "$latest"; }
docker() { echo "create $*" >> "$trace"; touch "$state"; }
skopeo() {
  case "$1" in
    inspect)
      if [[ -f "$state" ]]; then
        printf '{"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"%s"}}]}' "$platform"
      else
        echo "${failure:-manifest unknown}" >&2
        return 1
      fi ;;
    --override-os)
      printf '{"architecture":"%s","config":{"Labels":{"org.opencontainers.image.version":"0.3.0","org.opencontainers.image.revision":"%s"}}}' "$4" "$revision" ;;
    manifest-digest) echo sha256:sample ;;
    copy) echo "copy $*" >> "$trace"; touch "$state" ;;
    *) exit 2 ;;
  esac
}
export -f gh docker skopeo
publish() { bash scripts/publish-docker.sh "$1"; }
reject() {
  : > "$trace"
  if publish "$IMAGE" 2>"$dir/error"; then echo 'Invalid release accepted'; exit 1; fi
  test ! -s "$trace"
}

failure=denied reject
publish "$IMAGE"
grep -q 'create .*build-42-amd64 .*build-42-arm64' "$trace"
grep -q ':latest$' "$trace"
grep -q ':0.3$' "$trace"
: > "$trace"
latest=v0.4.0 publish "$IMAGE"
test ! -s "$trace"
revision=wrong reject
platform=amd64 reject
state="$dir/mirror" publish docker.io/example/qq-mcp
grep -q 'copy --all --preserve-digests .*docker.io/example/qq-mcp:0.3.0$' "$trace"
echo 'Docker registry checks passed'
