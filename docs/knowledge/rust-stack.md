# Rust stack

| Need | Crate | Licence | Notes |
|---|---|---|---|
| Raster decode | `image` 0.25 (png, jpeg, gif, webp, bmp, tiff, ico, tga, qoi, pnm) | MIT/Apache | `Limits` caps size; APNG decoder used in tests |
| SVG | `resvg`/`usvg` 0.51 | Apache/MIT | `Tree::from_data(data, &Options, &Resolvers)`; custom `ImageHrefResolver` blocks files/URLs; fonts via `FontdbResolver::system()` |
| Resize | `fast_image_resize` 6 | MIT/Apache | Lanczos3, `use_alpha(true)` = premultiplied; `crop()` for cover |
| Quantize | `color_quant` 2 (NeuQuant) | MIT | `imagequant` is GPL: **banned** |
| Deflate | `flate2` 1 (miniz_oxide), `zopfli` 0.8 | MIT/Apache | Zopfli only at effort 3, budgeted |
| CRC | `crc32fast` | MIT/Apache | PNG chunk CRCs |
| Parallelism | `rayon` | MIT/Apache | per-frame compression, decoding, Lottie assets |
| WebP anim | `webp-animation` 0.10 | MIT/Apache | builds libwebp via `libwebp-sys` (C compiler needed) |
| WebP still | `webp` 0.3 | MIT/Apache | `WebPConfig` for method/quality |
| JPEG | `jpeg-encoder` 0.6 | MIT/Apache | Lottie opaque assets |
| ZIP | `zip` 2 (deflate only) | MIT | dotLottie and download bundles |
| HTTP | `axum` 0.8 (+multipart), `tokio` | MIT | path params use `{id}` syntax in 0.8 |
| Embed UI | `rust-embed` 8 | MIT | files read from disk in debug builds, embedded in release |
| Passwords | `argon2` 0.6 | MIT/Apache-2.0 | Argon2id with default params; `hash_password(bytes)` |
| CLI | `clap` 4, `natord` | MIT/Apache | natural filename sort |
| Desktop/mobile | `tauri` 2 | MIT/Apache | `src-tauri/`, outside the workspace |
| UI player | `@lottiefiles/dotlottie-web` 0.83.2 (vendored) | MIT | wasm served locally (`setWasmUrl`) |

Build notes: needs a C toolchain (libwebp-sys compiles libwebp; `cc` + `cmake` not required). Release profile
uses thin LTO, 1 codegen unit and strip.
