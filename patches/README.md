# Patches

Local fixes applied via [`patch-package`](https://github.com/ds300/patch-package).
A `postinstall` hook in `package.json` reapplies them automatically on every
`npm install` (local, CI, Docker).

## Current patches

None. The `postinstall` hook stays so a hotfix against a scraper-site change
is one `npx patch-package` away; with no patch files it is a no-op.

## Retired patches

### `israeli-bank-scrapers-core+6.7.4.patch` (Discount `apollo/retail3/`)

Taught the Discount scraper the `/apollo/retail3/` post-login route (#75,
upstream [#1110](https://github.com/eshaham/israeli-bank-scrapers/issues/1110)).
Dropped when the dependency moved to 6.13.3, which ships both `retail3` URLs.

## Adding a new patch

```bash
# 1. Edit node_modules/<pkg>/...
# 2. Generate the patch
npx patch-package <pkg>
# 3. Commit the file in patches/ and document it in this README
```
