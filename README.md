# crossnotes (CrossPoint plugin)

Development repository. The installable payload is only
`crossnotes.crosspoint-plugin/`; everything else is dev-only.

## Develop
    python -m unittest discover -s tests -v
    node --test tests/test_plugin_js.mjs
    python tools/validate_plugin.py --repository . --tag v0.2.0 --output dist

## Release (owner-authorized only)
1. Bump `version` in the manifest; commit.
2. Tag `vMAJOR.MINOR.PATCH` matching the manifest. Never move or reuse a tag.
3. Create a draft Release, attach the validated ZIP, then publish it as a
   stable (non-draft, non-prerelease) Release. Enable release immutability
   in repo settings.
4. Make the repo public with the topic `crosspoint-plugin`.
