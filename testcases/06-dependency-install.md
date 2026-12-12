# 06 — Dependency Install Integrity

### TC-DEP-01: Package Manifest and Lockfile Stay Synchronized
- **Preconditions:** `package.json` and `package-lock.json`.
- **Steps:** Compare the root dependency declarations and dev dependency declarations in the lockfile against `package.json`; compare each declared package override with its locked package version.
- **Expected:** The manifest and lockfile agree, including the `glob` and `minimatch` overrides, so clean installs with `npm ci` can resolve the declared dependency tree.
