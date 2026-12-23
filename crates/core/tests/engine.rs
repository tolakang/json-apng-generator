use image::{AnimationDecoder, ImageEncoder, RgbaImage};
use janimate_core::{apng, quant, render, Format, InputFile, LottieImage, Settings};
use std::io::{Cursor, Read};

fn png_bytes(img: &RgbaImage) -> Vec<u8> {
    let mut v = Vec::new();
    image::codecs::png::PngEncoder::new(&mut v)
        .write_image(img.as_raw(), img.width(), img.height(), image::ExtendedColorType::Rgba8)
        .unwrap();
    v
}

/// Transparent bouncing ball with a soft alpha shadow.
fn ball_frames(n: usize, w: u32, h: u32) -> Vec<RgbaImage> {
    (0..n)
        .map(|i| {
            let t = i as f32 / n as f32;
            let cy = h as f32 * (0.25 + 0.45 * (t * std::f32::consts::PI).sin().abs());
            let cx = w as f32 * 0.5;
            let r = w as f32 * 0.15;
            RgbaImage::from_fn(w, h, |x, y| {
                let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
                let d = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
                if d < r {
                    let shade = (1.0 - (fx - cx + fy - cy) / (3.0 * r)).clamp(0.3, 1.0);
                    image::Rgba([(230.0 * shade) as u8, (60.0 * shade) as u8, (50.0 * shade) as u8, 255])
                } else {
                    let sy = h as f32 * 0.85;
                    let sd = (((fx - cx) / (r * 1.4)).powi(2) + ((fy - sy) / (r * 0.35)).powi(2)).sqrt();
                    if sd < 1.0 {
                        image::Rgba([0, 0, 0, ((1.0 - sd) * 110.0) as u8])
                    } else {
                        image::Rgba([0, 0, 0, 0])
                    }
                }
            })
        })
        .collect()
}

/// Opaque, photo-like noisy gradient with a moving square.
fn noisy_frames(n: usize, w: u32, h: u32) -> Vec<RgbaImage> {
    let mut seed = 12345u32;
    let mut rnd = move || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        (seed % 9) as i32 - 4
    };
    let base = RgbaImage::from_fn(w, h, |x, y| {
        let r = (x * 255 / w) as i32 + rnd();
        let g = (y * 255 / h) as i32 + rnd();
        image::Rgba([r.clamp(0, 255) as u8, g.clamp(0, 255) as u8, 128, 255])
    });
    (0..n)
        .map(|i| {
            let mut f = base.clone();
            let ox = (i as u32 * 4) % (w - 16);
            for y in 10..26 {
                for x in ox..ox + 16 {
                    f.put_pixel(x, y, image::Rgba([255, 255, 255, 255]));
                }
            }
            f
        })
        .collect()
}

fn inputs(frames: &[RgbaImage]) -> Vec<InputFile> {
    frames.iter().enumerate().map(|(i, f)| InputFile::new(format!("f{i:03}.png"), png_bytes(f))).collect()
}

fn decode_apng(bytes: &[u8]) -> Vec<(RgbaImage, f64)> {
    let dec = image::codecs::png::PngDecoder::new(Cursor::new(bytes)).unwrap();
    assert!(dec.is_apng().unwrap(), "not an APNG");
    dec.apng()
        .unwrap()
        .into_frames()
        .map(|f| {
            let f = f.unwrap();
            let (n, d) = f.delay().numer_denom_ms();
            (f.into_buffer(), n as f64 / d as f64)
        })
        .collect()
}

fn settings(q: u8, effort: u8, formats: Vec<Format>) -> Settings {
    Settings { quality: q, effort, formats, ..Settings::default() }
}

fn noop(_: f32, _: &str) {}

fn output(rep: &janimate_core::Report, f: Format) -> &janimate_core::Output {
    rep.outputs.iter().find(|o| o.format == f).unwrap()
}

#[test]
fn lossless_apng_is_pixel_exact() {
    for frames in [ball_frames(12, 96, 96), noisy_frames(8, 80, 48)] {
        let rep = render(&inputs(&frames), &settings(100, 2, vec![Format::Apng]), &noop).unwrap();
        let dec = decode_apng(&output(&rep, Format::Apng).bytes);
        assert_eq!(dec.len(), frames.len());
        for (i, (got, _)) in dec.iter().enumerate() {
            let want = &frames[i];
            for (a, b) in got.pixels().zip(want.pixels()) {
                if a.0[3] == 0 && b.0[3] == 0 {
                    continue;
                }
                assert_eq!(a.0, b.0, "frame {i} differs");
            }
        }
    }
}

#[test]
fn lossy_psnr_above_threshold_and_alpha_preserved() {
    let frames = ball_frames(16, 120, 120);
    let rep = render(&inputs(&frames), &settings(70, 2, vec![Format::Apng]), &noop).unwrap();
    let out = output(&rep, Format::Apng);
    let dec = decode_apng(&out.bytes);
    assert_eq!(dec.len(), frames.len());
    let mut min_psnr = f64::INFINITY;
    for (i, (got, _)) in dec.iter().enumerate() {
        min_psnr = min_psnr.min(quant::psnr(got, &frames[i]));
        // transparent corners stay transparent, ball centre stays opaque
        assert_eq!(got.get_pixel(0, 0).0[3], 0);
        let semi = got.pixels().filter(|p| p.0[3] > 0 && p.0[3] < 255).count();
        assert!(semi > 0, "soft shadow alpha lost");
    }
    assert!(min_psnr > 30.0, "psnr {min_psnr}");
}

#[test]
fn lossy_never_larger_than_lossless() {
    for frames in [ball_frames(10, 100, 100), noisy_frames(6, 96, 64)] {
        let ll = render(&inputs(&frames), &settings(100, 2, vec![Format::Apng, Format::Webp]), &noop).unwrap();
        for q in [40, 75, 95] {
            let ly = render(&inputs(&frames), &settings(q, 2, vec![Format::Apng, Format::Webp]), &noop).unwrap();
            for f in [Format::Apng, Format::Webp] {
                assert!(
                    output(&ly, f).size <= output(&ll, f).size,
                    "{f:?} q{q}: lossy {} > lossless {}",
                    output(&ly, f).size,
                    output(&ll, f).size
                );
            }
        }
    }
}

#[test]
fn zopfli_not_larger_than_fast_path() {
    let frames = noisy_frames(4, 64, 48);
    let sizes: Vec<usize> = [1u8, 2, 3]
        .iter()
        .map(|e| {
            output(&render(&inputs(&frames), &settings(100, *e, vec![Format::Apng]), &noop).unwrap(), Format::Apng).size
        })
        .collect();
    assert!(sizes[2] <= sizes[1] && sizes[1] <= sizes[0], "{sizes:?}");
    assert!(apng::zopfli_iterations(100_000_000) >= 1);
    assert!(apng::zopfli_iterations(1_000) == 15);
    assert!(apng::zopfli_iterations(10_000_000) < 15);
}

#[test]
fn identical_frames_are_merged() {
    let b = ball_frames(3, 64, 64);
    let seq = vec![b[0].clone(), b[0].clone(), b[1].clone(), b[1].clone(), b[1].clone(), b[0].clone()];
    let s = Settings { fps: 10.0, ..settings(100, 1, vec![Format::Apng, Format::Lottie, Format::Dotlottie]) };
    let rep = render(&inputs(&seq), &s, &noop).unwrap();
    assert_eq!(rep.stats.frames_unique, 3);
    let dec = decode_apng(&output(&rep, Format::Apng).bytes);
    assert_eq!(dec.len(), 3);
    let delays: Vec<f64> = dec.iter().map(|d| d.1).collect();
    assert_eq!(delays, vec![200.0, 300.0, 100.0]);
    let j: serde_json::Value = serde_json::from_slice(&output(&rep, Format::Lottie).bytes).unwrap();
    assert_eq!(j["layers"].as_array().unwrap().len(), 3);
    assert_eq!(j["assets"].as_array().unwrap().len(), 2, "first and last frame share one asset");
}

#[test]
fn lottie_and_dotlottie_structure() {
    let frames = ball_frames(6, 64, 64);
    let s = Settings { name: "ball".into(), ..settings(90, 1, vec![Format::Lottie, Format::Dotlottie]) };
    let rep = render(&inputs(&frames), &s, &noop).unwrap();
    let j: serde_json::Value = serde_json::from_slice(&output(&rep, Format::Lottie).bytes).unwrap();
    for k in ["v", "fr", "ip", "op", "w", "h", "layers", "assets"] {
        assert!(j.get(k).is_some(), "missing {k}");
    }
    assert_eq!(j["op"], 6);
    for a in j["assets"].as_array().unwrap() {
        assert_eq!(a["e"], 1);
        assert!(a["p"].as_str().unwrap().starts_with("data:image/"));
    }
    for l in j["layers"].as_array().unwrap() {
        assert_eq!(l["ty"], 2);
    }
    let zip_bytes = &output(&rep, Format::Dotlottie).bytes;
    let mut z = zip::ZipArchive::new(Cursor::new(zip_bytes)).unwrap();
    let mut m = String::new();
    z.by_name("manifest.json").unwrap().read_to_string(&mut m).unwrap();
    let m: serde_json::Value = serde_json::from_str(&m).unwrap();
    assert_eq!(m["version"], "2");
    assert_eq!(m["animations"][0]["id"], "ball");
    let mut a = String::new();
    z.by_name("a/ball.json").unwrap().read_to_string(&mut a).unwrap();
    let a: serde_json::Value = serde_json::from_str(&a).unwrap();
    for asset in a["assets"].as_array().unwrap() {
        assert_eq!(asset["u"], "/i/");
        assert_eq!(asset["e"], 0);
        let p = format!("i/{}", asset["p"].as_str().unwrap());
        assert!(z.by_name(&p).is_ok(), "missing {p}");
    }
}

#[test]
fn lottie_patch_layers_for_opaque_sequences() {
    let frames = noisy_frames(10, 96, 64);
    let s = Settings { lottie_image: LottieImage::Png, ..settings(100, 1, vec![Format::Lottie]) };
    let rep = render(&inputs(&frames), &s, &noop).unwrap();
    let o = output(&rep, Format::Lottie);
    assert!(o.note.as_deref().unwrap().starts_with("patch"), "{:?}", o.note);
    let off = render(&inputs(&frames), &Settings { delta: false, ..s }, &noop).unwrap();
    assert!(o.size < output(&off, Format::Lottie).size);
}

#[test]
fn target_size_is_honoured() {
    let frames = noisy_frames(8, 128, 96);
    for f in [Format::Apng, Format::Webp] {
        let free = render(&inputs(&frames), &settings(95, 1, vec![f]), &noop).unwrap();
        let target_kb = (output(&free, f).size / 1024 / 2).max(2) as u32;
        let s = Settings { target_kb: Some(target_kb), ..settings(95, 1, vec![f]) };
        let rep = render(&inputs(&frames), &s, &noop).unwrap();
        let o = output(&rep, f);
        assert!(o.size <= target_kb as usize * 1024 || !rep.warnings.is_empty(), "{f:?} {} > {} KB", o.size, target_kb);
        assert!(o.quality < 95);
    }
}

#[test]
fn webp_animation_decodes() {
    let frames = ball_frames(8, 64, 64);
    let rep = render(&inputs(&frames), &settings(100, 1, vec![Format::Webp]), &noop).unwrap();
    let bytes = &output(&rep, Format::Webp).bytes;
    let dec = image::codecs::webp::WebPDecoder::new(Cursor::new(bytes)).unwrap();
    let got: Vec<_> = dec.into_frames().collect::<Result<_, _>>().unwrap();
    assert_eq!(got.len(), 8);
    assert_eq!(got[3].buffer().get_pixel(0, 0).0[3], 0);
}

#[test]
fn svg_input_works_and_files_are_blocked() {
    let svg = |i: u32| {
        format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="{}" cy="20" r="8" fill="#08f"/></svg>"##,
            10 + i * 5
        )
    };
    let files: Vec<InputFile> = (0..4).map(|i| InputFile::new(format!("s{i}.svg"), svg(i).into_bytes())).collect();
    let s = Settings { width: Some(160), ..settings(100, 1, vec![Format::Apng]) };
    let rep = render(&files, &s, &noop).unwrap();
    assert_eq!((rep.stats.width, rep.stats.height), (160, 160));
    let dec = decode_apng(&output(&rep, Format::Apng).bytes);
    // rendered at target size: crisp opaque centre of the circle at 4x scale
    assert_eq!(dec[0].0.get_pixel(40, 80).0[3], 255);

    let evil = r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10"><image width="10" height="10" xlink:href="/etc/passwd"/><image width="10" height="10" href="https://example.com/x.png"/></svg>"#;
    let img =
        janimate_core::decode::render_svg(evil.as_bytes(), 10, 10, janimate_core::Fit::Contain, Default::default())
            .unwrap();
    assert!(img.pixels().all(|p| p.0[3] == 0), "external hrefs must not load");
}

#[test]
fn garbage_input_is_rejected() {
    let files = vec![InputFile::new("x.png", b"definitely not an image".to_vec())];
    assert!(render(&files, &Settings::default(), &noop).is_err());
    assert!(render(&[], &Settings::default(), &noop).is_err());
}

#[test]
fn fractional_fps_does_not_drift() {
    let total: u32 = (0..300).map(|i| apng::delay(i, 1, 29.97).0 as u32).sum();
    assert_eq!(total, (300.0f64 * 1000.0 / 29.97).round() as u32);
    assert_eq!(apng::delay(0, 3, 24.0), (3, 24));
}

#[test]
fn reverse_and_pingpong() {
    let b = ball_frames(4, 32, 32);
    let s = Settings { pingpong: true, ..settings(100, 1, vec![Format::Apng]) };
    let rep = render(&inputs(&b), &s, &noop).unwrap();
    assert_eq!(rep.stats.frames_timeline, 6);
    let s = Settings { reverse: true, ..settings(100, 1, vec![Format::Apng]) };
    let rep = render(&inputs(&b), &s, &noop).unwrap();
    let dec = decode_apng(&output(&rep, Format::Apng).bytes);
    assert_eq!(dec[0].0, b[3]);
}

#[test]
fn animated_gif_and_apng_inputs_expand_to_frames() {
    // Our own APNG output fed back in as a single input file.
    let b = ball_frames(5, 48, 48);
    let apng = render(&inputs(&b), &settings(100, 1, vec![Format::Apng]), &noop).unwrap();
    let file = InputFile::new("in.png", output(&apng, Format::Apng).bytes.clone());
    let rep = render(&[file], &settings(100, 1, vec![Format::Apng]), &noop).unwrap();
    // frames 2 and 3 of the bounce are identical, so the APNG holds 4 frames, one with a double delay
    assert_eq!(rep.stats.frames_in, 5, "input delays are kept as repeated ticks");
    let dec = decode_apng(&output(&rep, Format::Apng).bytes);
    let unique = [&b[0], &b[1], &b[2], &b[4]];
    assert_eq!(dec.len(), 4);
    assert_eq!(dec[2].1, 2.0 * dec[0].1, "merged frame keeps its double delay");
    for (i, (got, _)) in dec.iter().enumerate() {
        for (a, w) in got.pixels().zip(unique[i].pixels()) {
            if a.0[3] != 0 || w.0[3] != 0 {
                assert_eq!(a.0, w.0);
            }
        }
    }
    // Animated GIF.
    let mut gif = Vec::new();
    {
        let mut enc = image::codecs::gif::GifEncoder::new(&mut gif);
        for f in &b {
            let d = image::Delay::from_numer_denom_ms(1000, 24);
            enc.encode_frame(image::Frame::from_parts(f.clone(), 0, 0, d)).unwrap();
        }
    }
    let rep = render(&[InputFile::new("in.gif", gif)], &settings(90, 1, vec![Format::Webp]), &noop).unwrap();
    assert_eq!(rep.stats.frames_in, 5);
}

#[test]
fn max_colors_is_honoured_for_few_colour_content() {
    let b = ball_frames(4, 48, 48);
    let s =
        Settings { max_colors: Some(4), dither: janimate_core::Dither::None, ..settings(60, 1, vec![Format::Apng]) };
    let rep = render(&inputs(&b), &s, &noop).unwrap();
    let dec = decode_apng(&output(&rep, Format::Apng).bytes);
    let mut colours = std::collections::HashSet::new();
    for (f, _) in &dec {
        for p in f.pixels() {
            if p.0[3] > 0 {
                colours.insert(p.0);
            }
        }
    }
    assert!(colours.len() <= 4, "{} colours", colours.len());
}

#[test]
fn quantized_palette_keeps_dominant_colours_exact() {
    // noisy content forces NeuQuant; the flat flatten colour must survive bit-exact and undithered
    let frames: Vec<RgbaImage> = noisy_frames(4, 64, 64)
        .into_iter()
        .map(|mut f| {
            for y in 0..64 {
                for x in 0..64 {
                    if x < 20 || y < 20 {
                        f.put_pixel(x, y, image::Rgba([0x33, 0x66, 0x99, 255]));
                    }
                }
            }
            f
        })
        .collect();
    let pal = quant::build_palette(&frames, 64, 2);
    assert!(pal.contains(&[0x33, 0x66, 0x99, 255]), "dominant colour missing from palette");
    let out = quant::remap(&frames, &pal, janimate_core::Dither::Ordered);
    for y in 0..20 {
        for x in 0..20 {
            assert_eq!(out[0].get_pixel(x, y).0, [0x33, 0x66, 0x99, 255]);
        }
    }
}

#[test]
fn extra_sizes_export_every_format_at_each_size() {
    let b = ball_frames(4, 60, 40);
    let s = Settings { sizes: vec![0.5, 1.0, 0.5, f32::NAN], ..settings(80, 1, vec![Format::Apng, Format::Webp]) };
    let rep = render(&inputs(&b), &s, &noop).unwrap();
    let names: Vec<_> = rep.outputs.iter().map(|o| (o.name.as_str(), o.width, o.height)).collect();
    assert_eq!(
        names,
        vec![
            ("animation-60x40.png", 60, 40),
            ("animation-60x40.webp", 60, 40),
            ("animation-30x20.png", 30, 20),
            ("animation-30x20.webp", 30, 20)
        ]
    );
    let small = decode_apng(&rep.outputs[2].bytes);
    assert_eq!(small[0].0.dimensions(), (30, 20));
    // without extra sizes, names stay plain
    let rep = render(&inputs(&b), &settings(80, 1, vec![Format::Apng]), &noop).unwrap();
    assert_eq!(rep.outputs[0].name, "animation.png");
    assert_eq!((rep.outputs[0].width, rep.outputs[0].height), (60, 40));
}

#[test]
fn density_names_when_base_density_is_set() {
    let b = ball_frames(3, 90, 60);
    let s =
        Settings { sizes: vec![2.0 / 3.0, 1.0 / 3.0], base_density: Some(3.0), ..settings(80, 1, vec![Format::Apng]) };
    let rep = render(&inputs(&b), &s, &noop).unwrap();
    let names: Vec<_> = rep.outputs.iter().map(|o| (o.name.as_str(), o.width)).collect();
    assert_eq!(names, vec![("animation@3x.png", 90), ("animation@2x.png", 60), ("animation@1x.png", 30)]);
}

/// Move & scale from the preview: identity changes nothing, scale/offset land where expected, and
/// SVG inputs follow the same placement as raster ones.
#[test]
fn place_scales_and_moves_the_picture() {
    use janimate_core::{resize::place_into, Fit, Place};
    // 40×40 opaque red square on a 40×40 canvas.
    let red = RgbaImage::from_pixel(40, 40, image::Rgba([255, 0, 0, 255]));
    let same = place_into(&red, 40, 40, Fit::Contain, Place::default());
    assert_eq!(same, red, "identity placement is a no-op");
    let alpha = |img: &RgbaImage, x: u32, y: u32| img.get_pixel(x, y).0[3];
    // Half size, centred: covers 10..30.
    let half = place_into(&red, 40, 40, Fit::Contain, Place { scale: 0.5, x: 0.0, y: 0.0, rotate: 0.0 });
    assert_eq!((alpha(&half, 5, 20), alpha(&half, 20, 20), alpha(&half, 35, 20)), (0, 255, 0));
    // Half size moved right by a quarter of the canvas: covers 20..40.
    let right = place_into(&red, 40, 40, Fit::Contain, Place { scale: 0.5, x: 0.25, y: 0.0, rotate: 0.0 });
    assert_eq!((alpha(&right, 15, 20), alpha(&right, 25, 20), alpha(&right, 39, 20)), (0, 255, 255));
    // Double size: the canvas is fully covered (cropped), still the same size.
    let big = place_into(&red, 40, 40, Fit::Contain, Place { scale: 2.0, x: 0.1, y: -0.1, rotate: 0.0 });
    assert_eq!(big.dimensions(), (40, 40));
    assert!(big.pixels().all(|p| p.0[3] == 255));
    // Off the canvas entirely: empty frame, no panic.
    let gone = place_into(&red, 40, 40, Fit::Cover, Place { scale: 1.0, x: 1.5, y: 0.0, rotate: 0.0 });
    assert!(gone.pixels().all(|p| p.0[3] == 0));

    // Through the whole pipeline, raster and SVG agree on where the picture went.
    let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>"#;
    let mut s = settings(100, 1, vec![Format::Apng]);
    s.place = Place { scale: 0.5, x: -0.25, y: 0.25, rotate: 0.0 };
    for files in [inputs(std::slice::from_ref(&red)), vec![InputFile::new("a.svg", svg.as_bytes().to_vec())]] {
        let rep = render(&files, &s, &noop).unwrap();
        let (f, _) = decode_apng(&output(&rep, Format::Apng).bytes).remove(0);
        // covers x 0..20, y 20..40
        assert_eq!((alpha(&f, 10, 30), alpha(&f, 30, 30), alpha(&f, 10, 10)), (255, 0, 0), "{}", files[0].name);
    }
}

/// Rotate (Move & scale): a wide bar turned 90° stands upright, the same for raster and SVG inputs.
#[test]
fn place_rotates_raster_and_svg_alike() {
    use janimate_core::Place;
    let bar = RgbaImage::from_pixel(40, 20, image::Rgba([0, 120, 255, 255]));
    let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="rgb(0,120,255)"/></svg>"#;
    let mut s = settings(100, 1, vec![Format::Apng]);
    s.width = Some(40);
    s.height = Some(40);
    s.place = Place { rotate: 90.0, ..Place::default() };
    for files in [inputs(std::slice::from_ref(&bar)), vec![InputFile::new("bar.svg", svg.as_bytes().to_vec())]] {
        let rep = render(&files, &s, &noop).unwrap();
        let (f, _) = decode_apng(&output(&rep, Format::Apng).bytes).remove(0);
        let a = |x: u32, y: u32| f.get_pixel(x, y).0[3];
        // upright: x 10..30, y 0..40
        assert_eq!((a(20, 3), a(20, 36), a(4, 20), a(35, 20)), (255, 255, 0, 0), "{}", files[0].name);
    }
    // -270 is the same turn as 90, and angles are kept in -180..=180
    let n = Settings { place: Place { rotate: -270.0, ..Place::default() }, ..Settings::default() }.normalized();
    assert!((n.place.rotate - 90.0).abs() < 1e-3);
}

/// Frames over the size limit shrink in proportion (3375×7308 used to come out 3375×4096).
#[test]
fn oversize_frames_keep_their_shape() {
    use janimate_core::resize::{canvas_size, limit_size};
    assert_eq!(canvas_size((3375, 7308), None, None, None), (1892, 4096));
    assert_eq!(canvas_size((1125, 2436), None, None, None), (1125, 2436));
    assert_eq!(limit_size(8192.0, 4096.0), (4096, 2048));
    // an over-limit @3x source still gives a true @1x
    let mut s = settings(100, 1, vec![Format::Apng]);
    s.sizes = vec![1.0 / 3.0];
    s.base_density = Some(3.0);
    let rep = render(&inputs(&[RgbaImage::new(300, 6000)]), &s, &noop).unwrap();
    let got: Vec<_> = rep.outputs.iter().map(|o| (o.width, o.height)).collect();
    assert_eq!(got, [(205, 4096), (100, 2000)]);
}

/// Exact pixel sizes come in as factors of the main size, which itself can be left out.
#[test]
fn main_size_can_be_skipped() {
    let files = inputs(&[RgbaImage::from_pixel(2000, 1000, image::Rgba([200, 30, 30, 255]))]);
    let s = Settings { sizes: vec![90.0 / 2000.0], skip_main: true, ..settings(80, 1, vec![Format::Apng]) };
    let r = render(&files, &s, &noop).unwrap();
    assert_eq!(r.outputs.iter().map(|o| (o.width, o.height)).collect::<Vec<_>>(), [(90, 45)]);
    assert!(r.outputs[0].name.ends_with("-90x45.png"), "{}", r.outputs[0].name);
    // with no other size there is nothing to leave out
    let only = Settings { skip_main: true, ..settings(80, 1, vec![Format::Apng]) };
    assert_eq!(render(&files, &only, &noop).unwrap().outputs[0].width, 2000);
}

#[test]
fn lottie_pictures_hold_more_detail_than_the_canvas() {
    let src = ball_frames(3, 400, 300);
    let base = Settings { width: Some(40), height: Some(30), ..settings(100, 1, vec![Format::Lottie]) };
    let doc = |s: &Settings, files: &[InputFile]| -> serde_json::Value {
        let rep = render(files, s, &noop).unwrap();
        serde_json::from_slice(&output(&rep, Format::Lottie).bytes).unwrap()
    };
    let width = |detail: f32, quality: u8| {
        let v = doc(&Settings { lottie_detail: detail, quality, ..base.clone() }, &inputs(&src));
        assert_eq!((v["w"].as_u64(), v["h"].as_u64()), (Some(40), Some(30)), "the canvas keeps the export size");
        let (w, k) = (v["assets"][0]["w"].as_f64().unwrap(), v["layers"][0]["ks"]["s"]["k"][0].as_f64().unwrap());
        assert!((w * k / 100.0 - 40.0).abs() < 0.01, "layers shrink the picture to the canvas");
        w as u32
    };
    assert_eq!(width(0.0, 100), 160);
    assert_eq!(width(0.0, 80), 120);
    assert_eq!(width(1.0, 100), 40);
    assert_eq!(width(64.0, 100), 400, "never more than the source has");
    // A source no larger than the export has nothing to add.
    let v = doc(&base, &inputs(&ball_frames(2, 40, 30)));
    assert_eq!(v["assets"][0]["w"], 40);
    // Patches of an opaque sequence land in canvas units.
    let v = doc(&Settings { background: Some("#fff".into()), ..base.clone() }, &inputs(&src));
    for l in v["layers"].as_array().unwrap() {
        assert!(l["ks"]["p"]["k"][0].as_f64().unwrap() < 40.0);
    }
    // Rounding 401×299 to a 40-wide canvas must not leave a see-through edge in the larger pictures.
    let rep = render(&inputs(&noisy_frames(3, 401, 299)), &Settings { height: None, ..base.clone() }, &noop).unwrap();
    assert!(!rep.warnings.iter().any(|w| w.contains("transparent")), "{:?}", rep.warnings);
    // A size limit wins over detail.
    let s = Settings { target_kb: Some(4), lottie_detail: 64.0, ..base };
    let rep = render(&inputs(&src), &s, &noop).unwrap();
    let o = output(&rep, Format::Lottie);
    assert!(o.size <= 4096 || rep.warnings.iter().any(|w| w.contains("could not reach")), "{}", o.size);
}

#[test]
fn best_trade_prefers_sharp_when_it_is_cheap() {
    use janimate_core::quant::best_trade;
    assert_eq!(best_trade(&[(1000, 36.0), (1200, 41.0)]), 1, "5 dB for 20 % more is worth it");
    assert_eq!(best_trade(&[(1000, 36.0), (1050, 36.1)]), 0, "0.1 dB is not");
    assert_eq!(best_trade(&[(1000, 36.0), (1600, 60.0)]), 0, "never more than half as much again");
    assert_eq!(best_trade(&[(1000, 0.0), (900, 0.0)]), 1, "with a size limit only size counts");
}

/// Lines and texture must come out crisp: dithering used to cost about 4 dB here.
#[test]
fn lossy_palette_keeps_detail() {
    let frames: Vec<RgbaImage> = (0..3)
        .map(|k| {
            RgbaImage::from_fn(96, 96, |x, y| {
                let line = (x + k) % 12 < 2 || y % 16 < 2;
                let shade = (x * 2) as u8;
                image::Rgba(if line {
                    [90, 40, 20, 255]
                } else {
                    [240 - shade / 4, 200 - shade / 3, 120 + shade / 2, 255]
                })
            })
        })
        .collect();
    let pal = janimate_core::quant::build_palette(&frames, 170, 2);
    let out = janimate_core::quant::remap(&frames, &pal, janimate_core::settings::Dither::Ordered);
    for (a, b) in frames.iter().zip(&out) {
        let db = janimate_core::quant::psnr(a, b);
        assert!(db > 42.0, "{db:.1} dB");
    }
}

#[test]
fn animated_input_keeps_its_delays_in_every_order() {
    // Three pictures shown 200, 100 and 300 ms, at 10 fps: ticks A A B C C C.
    let mut gif = Vec::new();
    {
        let mut enc = image::codecs::gif::GifEncoder::new(&mut gif);
        for (c, ms) in [([255, 0, 0, 255], 200), ([0, 255, 0, 255], 100), ([0, 0, 255, 255], 300)] {
            let img = RgbaImage::from_pixel(8, 8, image::Rgba(c));
            enc.encode_frame(image::Frame::from_parts(img, 0, 0, image::Delay::from_numer_denom_ms(ms, 1))).unwrap();
        }
    }
    let files = [InputFile::new("a.gif", gif)];
    let run = |reverse, pingpong, dedupe| {
        let s = Settings { fps: 10.0, reverse, pingpong, dedupe, ..Settings::default() };
        let (tl, stats) = janimate_core::prepare(&files, &s, &|_, _| {}).unwrap();
        assert_eq!(stats.frames_timeline as u32, tl.durations.iter().sum::<u32>());
        let name = |f: &RgbaImage| ["A", "B", "C"][f.get_pixel(4, 4).0[..3].iter().position(|v| *v > 200).unwrap()];
        tl.frames.iter().zip(&tl.durations).map(|(f, d)| name(f).repeat(*d as usize)).collect::<Vec<_>>().join(" ")
    };
    assert_eq!(run(false, false, true), "AA B CCC");
    assert_eq!(run(true, false, true), "CCC B AA");
    assert_eq!(run(false, true, true), "AA B CCCCC B A");
    assert_eq!(run(false, false, false), "A A B C C C");
}

#[test]
fn a_cancelled_export_ends_early() {
    let files = [InputFile::new("a.png", png_bytes(&RgbaImage::new(8, 8)))];
    let s = Settings::default();
    s.cancel.cancel();
    assert!(matches!(render(&files, &s, &|_, _| {}), Err(janimate_core::Error::Cancelled)));
}
