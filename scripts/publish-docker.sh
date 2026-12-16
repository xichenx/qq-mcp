#!/usr/bin/env bash
# Called after both native smoke tests pass. Only move aliases for the latest release.
set -euo pipefail
target=${1:?Missing registry repository}
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
version=${TAG#v}
ref="$target:$version"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

verify_index() {
  skopeo inspect --raw "docker://$ref" > "$tmp/index"
  jq -e '[.manifests[].platform | .os + "/" + .architecture] | sort == ["linux/amd64","linux/arm64"]' "$tmp/index" >/dev/null
  for arch in amd64 arm64; do
    skopeo --override-os linux --override-arch "$arch" inspect --config "docker://$ref" |
      jq -e --arg arch "$arch" --arg revision "$GITHUB_SHA" --arg version "$version" '
        .architecture == $arch and
        .config.Labels["org.opencontainers.image.revision"] == $revision and
        .config.Labels["org.opencontainers.image.version"] == $version' >/dev/null
  done
}

if skopeo inspect --raw "docker://$ref" >/dev/null 2>"$tmp/error"; then
  echo "Checking existing $ref without overwriting it"
elif grep -Eqi 'manifest unknown|manifest_unknown' "$tmp/error"; then
  if [[ "$target" == "$IMAGE" ]]; then
    docker buildx imagetools create -t "$ref" \
      "$IMAGE:build-$GITHUB_RUN_ID-amd64" "$IMAGE:build-$GITHUB_RUN_ID-arm64"
  else
    skopeo copy --all --preserve-digests "docker://$IMAGE:$version" "docker://$ref"
  fi
else
  cat "$tmp/error" >&2
  exit 1
fi
verify_index
digest=$(skopeo manifest-digest "$tmp/index")
if [[ "$target" != "$IMAGE" ]]; then
  skopeo inspect --raw "docker://$IMAGE:$version" > "$tmp/source"
  cmp "$tmp/source" "$tmp/index"
fi
latest=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
if [[ "$latest" == "$TAG" ]]; then
  for alias in "${version%.*}" latest; do
    skopeo copy --all --preserve-digests "docker://$target@$digest" "docker://$target:$alias"
    skopeo inspect --raw "docker://$target:$alias" > "$tmp/alias"
    cmp "$tmp/index" "$tmp/alias"
  done
fi
echo "Verified $ref ($digest) · linux/amd64 + linux/arm64" >> "$GITHUB_STEP_SUMMARY"
