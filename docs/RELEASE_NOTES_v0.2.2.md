# re-dbviewer v0.2.2

## Changed
- **DuckDB is now an optional build feature.** Its bundled C++ engine made every build take 10+ minutes and the installers much larger, so it is off by default. Standard installers and `build-from-source.sh` build without it (much faster, smaller). The DuckDB entry only appears in the engine list when the build includes it. To include it: `npm run tauri build -- --features engine-duckdb` or `build-from-source.sh --with-duckdb`. Opening a saved DuckDB connection in a build without it shows a clear message. SQLite is unaffected.

## Fixed
- **Blurry dialogs.** Dialogs (Visual Query Builder, Visualize Data, Preferences, …) were centered with a transform that left text on half-pixel positions and zoom-animated on open; the overlay also blurred the app behind. They are now centered by layout, fade only, and dim instead of blur. Tall dialogs scroll instead of being cut off on small windows.

## Docs
- Refreshed screenshots (including the JSON cell viewer) and the demo tour recording.

Earlier notes: [v0.2.1](RELEASE_NOTES_v0.2.1.md) · [v0.2.0](RELEASE_NOTES_v0.2.0.md).
