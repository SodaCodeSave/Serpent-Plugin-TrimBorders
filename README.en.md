# Trim Transparent & White Borders (Serpent Plugin)

[简体中文](./README.md) | English

Detect and remove excess transparent borders or white borders on all four sides of an image, preview the result side by side, and replace the asset in place while keeping its ID, tags, and folder location.

## Features

- **Two entry points**: right-click selected PNG/JPEG/WebP/AVIF/TIFF/GIF images → "裁剪边缘：选中图片"; workspace menu → "裁剪边缘：扫描整个库" (cancelable background Job).
- **Automatic fallback and switchable detection mode**: defaults to transparent borders only and automatically falls back to white borders when no transparent border is found; can also be fixed to white only or both. Scans each side for contiguous blank pixels, with configurable alpha threshold, white tolerance, and safety padding.
- **Visual preview**: iframe dialog shows before/after thumbnails, size changes, and trimmed area percentage on a plain #fff background, with per-image checkboxes (plus select-all / invert) so only checked images are overwritten in place. Hovering either thumbnail opens a cursor-following dual magnifier whose panes map to the same content position through the crop box, with mouse-wheel zoom from 1.5× to 8×; mode and parameters can be adjusted and recalculated inside the dialog.
- **In-place replacement**: writes PNG (alpha preserved) for non-JPEG sources and JPEG for JPEG sources through `assets.replaceContent` with `expectedRevisionId` to prevent concurrent overwrites. Nothing is modified until you confirm.
- **Safe skips**: images with no excess border, fully blank images, animated images (optional), linked assets (optional), oversized files, and decode failures are skipped and counted.

## Runtime and permissions

`runtime.mode` is `unrestricted`. This plugin runs in a local Node.js utility process and spawns the host-provided FFmpeg/ffprobe binaries to decode and re-encode images. It has direct Node capability; the declared permissions are Serpent API capability gates and user risk disclosure, **not** a sandbox boundary around Node code. It makes no network requests, stores no plugin data, and bundles no native modules, third-party binaries, or npm dependencies.

Declared permissions: `library.read`, `asset.read`, `content.read`, `content.write`, `media.binaries`, `storage.read`, `ui.dialogs`, `ui.notify`, `job.manage`.

`content.write` replaces asset contents in place and there is no undo or trash step; always review the preview before submitting.

## Supported platforms

`any` — pure JavaScript with no bundled native binaries. Runs on `darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`, `linux-x64`, and `linux-arm64` using Serpent's bundled FFmpeg/ffprobe.

## Installation

Install from **Settings → Plugins → Plugin Community**, or go to **Advanced Install** and paste `https://github.com/SodaCodeSave/Serpent-Plugin-TrimBorders`, or download `com.serpent.trim-transparent-1.0.0-any.zip` from the [latest Release](https://github.com/SodaCodeSave/Serpent-Plugin-TrimBorders/releases/latest) and select **Local ZIP**. Trust and enable the plugin in plugin settings before use.

Release ZIPs contain flat relative POSIX paths and ship with `SHA256SUMS`. No `npm install` or build step is required.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `border-mode` | `transparent` | `transparent` transparent only (auto-falls back to white when none found), `white` white only, `both` both |
| `alpha-threshold` | 0 | Alpha ≤ this value counts as transparent |
| `white-threshold` | 16 | RGB channels all ≥ 255 - tolerance count as white; 0 means pure white only |
| `padding` | 0 | Extra pixels kept around the detected content box |
| `max-image-bytes` | 20 | Skip images larger than this many MB |
| `workers` | 3 | Concurrent decode subprocesses |
| `include-linked` | false | Include linked assets |
| `skip-animated` | true | Skip GIF and animated WebP |

Library scan lets you adjust mode, thresholds, padding, linked assets, and animated handling before starting; the preview dialog also lets you recalculate with new parameters.

## License

MIT
