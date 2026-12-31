//! One vector mark for all three sizes: Iridescent Pearl orb with a rounded delta wing.
use super::{fill_rounded, Palette, Rect};
use tiny_skia::{
    Color, FillRule, GradientStop, LineCap, LineJoin, Mask, Paint, Path, PathBuilder, Pixmap,
    Point, RadialGradient, Shader, SpreadMode, Stroke, Transform,
};

fn color(rgb: [u8; 3]) -> Color {
    Color::from_rgba8(rgb[0], rgb[1], rgb[2], 255)
}

fn color_a(rgb: [u8; 3], a: u8) -> Color {
    Color::from_rgba8(rgb[0], rgb[1], rgb[2], a)
}

fn paint(
    pix: &mut Pixmap,
    path: &Path,
    shader: Shader<'static>,
    transform: Transform,
    mask: Option<&Mask>,
) {
    pix.fill_path(
        path,
        &Paint {
            shader,
            ..Paint::default()
        },
        FillRule::Winding,
        transform,
        mask,
    );
}

fn delta_wing() -> Path {
    // 方案 D（幻彩珠光）：对称圆角跃迁三角翼，取代旧版斜压粗黑箭头指针。
    let mut p = PathBuilder::new();
    p.move_to(0.0, -10.35);
    p.cubic_to(1.04, -10.35, 1.81, -9.77, 2.26, -8.80);
    p.line_to(8.09, 4.92);
    p.cubic_to(8.74, 6.47, 7.18, 8.02, 5.69, 7.25);
    p.line_to(0.91, 4.85);
    p.cubic_to(0.32, 4.53, -0.32, 4.53, -0.91, 4.85);
    p.line_to(-5.69, 7.25);
    p.cubic_to(-7.18, 8.02, -8.74, 6.47, -8.09, 4.92);
    p.line_to(-2.26, -8.80);
    p.cubic_to(-1.81, -9.77, -1.04, -10.35, 0.0, -10.35);
    p.close();
    p.finish().expect("static delta wing path")
}

fn specular_highlight() -> Path {
    // 对应 SVG 左上角椭圆高光（rotated -18 deg），由球体 mask 裁剪避免溢出。
    let mut p = PathBuilder::new();
    let rx = 14.2_f32;
    let ry = 7.1_f32;
    let k = 0.552_284_8;
    p.move_to(rx, 0.0);
    p.cubic_to(rx, ry * k, rx * k, ry, 0.0, ry);
    p.cubic_to(-rx * k, ry, -rx, ry * k, -rx, 0.0);
    p.cubic_to(-rx, -ry * k, -rx * k, -ry, 0.0, -ry);
    p.cubic_to(rx * k, -ry, rx, -ry * k, rx, 0.0);
    p.close();
    p.finish().expect("static highlight path")
}

pub(super) fn draw(
    pix: &mut Pixmap,
    cx: f32,
    cy: f32,
    radius: f32,
    pal: Palette,
    pulse: Option<f32>,
) {
    let light = pal.bg.0 > 128;
    let scale = radius / 22.0;
    let tr = Transform::from_row(scale, 0.0, 0.0, scale, cx, cy);
    let circle = PathBuilder::from_circle(0., 0., 22.).expect("static orb");

    // 1. 珠光底球径向渐变（雾蓝 / 薰衣草 / 珍珠白）
    let (base_stops, base_colors) = if light {
        (
            [0.0, 0.36, 0.68, 1.0],
            [
                [255, 255, 255],
                [224, 231, 255],
                [196, 181, 253],
                [147, 197, 253],
            ],
        )
    } else {
        (
            [0.0, 0.32, 0.72, 1.0],
            [
                [233, 213, 255],
                [139, 92, 246],
                [59, 130, 246],
                [30, 27, 75],
            ],
        )
    };
    let stops = base_stops
        .into_iter()
        .zip(base_colors)
        .map(|(t, c)| GradientStop::new(t, color(c)))
        .collect();
    let focal = Point::from_xy(-9.68, -10.56);
    let shader = RadialGradient::new(
        focal,
        focal,
        33.4,
        stops,
        SpreadMode::Pad,
        Transform::identity(),
    )
    .expect("positive radius");
    paint(pix, &circle, shader, tr, None);

    // 2. 右下角薄荷青叠层光晕
    let mint_rgb = if light {
        [110, 231, 183]
    } else {
        [52, 211, 153]
    };
    let mint_alpha = if light { 166 } else { 133 };
    let mint_center = Point::from_xy(13.2, 11.44);
    let mint_shader = RadialGradient::new(
        mint_center,
        mint_center,
        24.2,
        vec![
            GradientStop::new(0.0, color_a(mint_rgb, mint_alpha)),
            GradientStop::new(1.0, color_a(mint_rgb, 0)),
        ],
        SpreadMode::Pad,
        Transform::identity(),
    )
    .expect("positive mint radius");
    paint(pix, &circle, mint_shader, tr, None);

    // 3. 左上角玻璃高光（严格裁剪在球内）
    if let Some(mut mask) = Mask::new(pix.width(), pix.height()) {
        mask.fill_path(&circle, FillRule::Winding, true, tr);
        let mut gloss = Paint::default();
        gloss.set_color_rgba8(255, 255, 255, if light { 184 } else { 128 });
        let gloss_tr = Transform::from_rotate(-18.0)
            .post_translate(-7.7, -15.5)
            .post_concat(tr);
        pix.fill_path(
            &specular_highlight(),
            &gloss,
            FillRule::Winding,
            gloss_tr,
            Some(&mask),
        );
    }

    // 4. 球体边缘细描边
    let mut rim = Paint::default();
    if light {
        rim.set_color_rgba8(255, 255, 255, 224);
    } else {
        rim.set_color_rgba8(221, 214, 254, 178);
    }
    let rim_circle = PathBuilder::from_circle(0., 0., 21.5).expect("static rim");
    pix.stroke_path(
        &rim_circle,
        &rim,
        &Stroke {
            width: if light { 1.15 } else { 0.85 },
            ..Stroke::default()
        },
        tr,
        None,
    );

    // 5. 聆听 / 呼吸态薰衣草光环
    if let Some(phase) = pulse {
        let rgb = if light {
            [139, 92, 246]
        } else {
            [196, 181, 253]
        };
        rim.set_color_rgba8(rgb[0], rgb[1], rgb[2], (160.0 + 60.0 * phase.sin()) as u8);
        pix.stroke_path(
            &circle,
            &rim,
            &Stroke {
                width: 2.0,
                ..Stroke::default()
            },
            tr,
            None,
        );
    }

    // 6. 中央圆角跃迁三角翼 + 浅底微投影增强对比度
    let wing = delta_wing();
    let (sh_rgb, sh_a, sh_dy, sh_w) = if light {
        ([99, 102, 241], 48, 0.85, 2.1)
    } else {
        ([15, 23, 42], 68, 0.7, 1.8)
    };
    let mut shadow = Paint::default();
    shadow.set_color_rgba8(sh_rgb[0], sh_rgb[1], sh_rgb[2], sh_a);
    pix.stroke_path(
        &wing,
        &shadow,
        &Stroke {
            width: sh_w,
            ..Stroke::default()
        },
        tr.pre_translate(0., sh_dy),
        None,
    );
    let mut fill = Paint::default();
    fill.set_color_rgba8(255, 255, 255, if light { 248 } else { 245 });
    pix.fill_path(&wing, &fill, FillRule::Winding, tr, None);
    if light {
        let mut wing_outline = Paint::default();
        wing_outline.set_color_rgba8(255, 255, 255, 210);
        pix.stroke_path(
            &wing,
            &wing_outline,
            &Stroke {
                width: 0.45,
                ..Stroke::default()
            },
            tr,
            None,
        );
    }
}

pub(super) fn waveform(
    pix: &mut Pixmap,
    bars: &[f32; 12],
    x: f32,
    y: f32,
    scale: f32,
    pal: Palette,
) {
    let (r, g, b) = if pal.bg.0 > 128 {
        (10, 110, 100)
    } else {
        (107, 224, 206)
    };
    // 使用麦克风的真实 RMS，平方根映射让小音量也可辨。静音只画基线，不伪造波形。
    for (i, &level) in bars.iter().enumerate() {
        let energy = if level.is_finite() {
            level.clamp(0., 1.).sqrt()
        } else {
            0.
        };
        let h = 3. + 19. * energy;
        fill_rounded(
            pix,
            Rect {
                x: x + 4.1 * i as f32,
                y: y - h / 2.,
                w: 2.6,
                h,
            }
            .scaled(scale),
            1.3 * scale,
            (r, g, b, (130. + 125. * energy) as u8),
        );
    }
}

/// 在语音胶囊左侧绘制抗锯齿矢量麦克风图标（14×14 逻辑坐标，居中于 cx, cy）。
pub(super) fn draw_mic_icon(pix: &mut Pixmap, cx: f32, cy: f32, scale: f32, rgb: (u8, u8, u8)) {
    let s = scale;
    let mut paint = Paint::default();
    paint.set_color_rgba8(rgb.0, rgb.1, rgb.2, 235);
    let stroke = Stroke {
        width: 1.55 * s,
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        ..Stroke::default()
    };
    // 麦克风胶囊头
    let head = Rect {
        x: cx - 2.3,
        y: cy - 5.6,
        w: 4.6,
        h: 7.0,
    }
    .scaled(s);
    fill_rounded(pix, head, 2.3 * s, (rgb.0, rgb.1, rgb.2, 235));
    // U 型支架与底座竖杆
    let mut pb = PathBuilder::new();
    pb.move_to((cx - 4.4) * s, (cy - 1.2) * s);
    pb.cubic_to(
        (cx - 4.4) * s,
        (cy + 3.6) * s,
        (cx + 4.4) * s,
        (cy + 3.6) * s,
        (cx + 4.4) * s,
        (cy - 1.2) * s,
    );
    pb.move_to(cx * s, (cy + 3.0) * s);
    pb.line_to(cx * s, (cy + 5.6) * s);
    if let Some(path) = pb.finish() {
        pix.stroke_path(&path, &paint, &stroke, Transform::identity(), None);
    }
}

/// 在聆听态语音胶囊左侧绘制 4 条白色迷你实时波形。
pub(super) fn draw_mini_wave(
    pix: &mut Pixmap,
    levels: &[f32; 12],
    x: f32,
    cy: f32,
    scale: f32,
    rgb: (u8, u8, u8),
) {
    for (idx, sample_i) in [2usize, 5, 7, 9].into_iter().enumerate() {
        let level = levels[sample_i];
        let energy = if level.is_finite() {
            level.clamp(0., 1.).sqrt()
        } else {
            0.
        };
        let base = [4.5, 9.0, 6.5, 8.0][idx];
        let h = (base * 0.65 + 7.5 * energy).clamp(3.5, 13.0);
        fill_rounded(
            pix,
            Rect {
                x: x + idx as f32 * 3.8,
                y: cy - h * 0.5,
                w: 2.0,
                h,
            }
            .scaled(scale),
            1.0 * scale,
            (rgb.0, rgb.1, rgb.2, 245),
        );
    }
}

/// 在圆形发送按钮中央绘制绝对居中的抗锯齿矢量向上箭头。
pub(super) fn draw_send_arrow(pix: &mut Pixmap, cx: f32, cy: f32, scale: f32, rgb: (u8, u8, u8)) {
    let s = scale;
    let mut paint = Paint::default();
    paint.set_color_rgba8(rgb.0, rgb.1, rgb.2, 250);
    let stroke = Stroke {
        width: 2.1 * s,
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        ..Stroke::default()
    };
    let mut pb = PathBuilder::new();
    pb.move_to(cx * s, (cy + 5.2) * s);
    pb.line_to(cx * s, (cy - 4.8) * s);
    pb.move_to((cx - 4.4) * s, (cy - 0.6) * s);
    pb.line_to(cx * s, (cy - 5.0) * s);
    pb.line_to((cx + 4.4) * s, (cy - 0.6) * s);
    if let Some(path) = pb.finish() {
        pix.stroke_path(&path, &paint, &stroke, Transform::identity(), None);
    }
}
