//! One vector mark for all three sizes. The light source stays at the upper left.
use super::{fill_rounded, Palette, Rect};
use tiny_skia::{
    Color, FillRule, GradientStop, LinearGradient, Paint, Path, PathBuilder, Pixmap, Point,
    RadialGradient, Shader, SpreadMode, Stroke, Transform,
};

fn color(rgb: [u8; 3]) -> Color {
    Color::from_rgba8(rgb[0], rgb[1], rgb[2], 255)
}

fn paint(pix: &mut Pixmap, path: &Path, shader: Shader<'static>, transform: Transform) {
    pix.fill_path(
        path,
        &Paint {
            shader,
            ..Paint::default()
        },
        FillRule::Winding,
        transform,
        None,
    );
}

fn pointer() -> Path {
    let mut p = PathBuilder::new();
    p.move_to(-3.2, -1.0);
    p.quad_to(-4.8, -5.4, -0.4, -3.5);
    p.line_to(20.0, 5.5);
    p.cubic_to(23.8, 7.2, 23.2, 10.2, 19.8, 10.8);
    p.line_to(13.4, 11.9);
    p.quad_to(11.6, 12.3, 11.2, 14.1);
    p.line_to(9.7, 20.3);
    p.cubic_to(8.9, 23.7, 5.9, 23.7, 4.6, 20.1);
    p.close();
    p.finish().expect("static pointer path")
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
    let top = Point::from_xy(-9., -14.);
    let edge = Point::from_xy(0., 0.);
    let steps = if light {
        [
            [255, 255, 255],
            [252, 252, 255],
            [238, 239, 244],
            [192, 196, 208],
            [245, 246, 251],
        ]
    } else {
        [
            [255, 255, 255],
            [233, 241, 255],
            [190, 206, 235],
            [104, 128, 173],
            [210, 224, 254],
        ]
    };
    let stops = [0., 0.34, 0.72, 0.938, 1.]
        .into_iter()
        .zip(steps)
        .map(|(t, c)| GradientStop::new(t, color(c)))
        .collect();
    let shader = RadialGradient::new(
        top,
        edge,
        22.,
        stops,
        SpreadMode::Pad,
        Transform::identity(),
    )
    .expect("positive radius");
    paint(pix, &circle, shader, tr);
    let mut rim = Paint::default();
    rim.set_color_rgba8(255, 255, 255, 190);
    pix.stroke_path(
        &circle,
        &rim,
        &Stroke {
            width: 0.85,
            ..Stroke::default()
        },
        tr,
        None,
    );
    if let Some(phase) = pulse {
        let rgb = if light {
            [12, 119, 106]
        } else {
            [105, 224, 208]
        };
        rim.set_color_rgba8(rgb[0], rgb[1], rgb[2], (183.0 + 52.0 * phase.sin()) as u8);
        pix.stroke_path(
            &circle,
            &rim,
            &Stroke {
                width: 1.95,
                ..Stroke::default()
            },
            tr,
            None,
        );
    }
    // 独立的指针投影突出层次，不使用真实鼠标图标或系统光标。
    let path = pointer();
    for (width, dy, a) in [(5., 1.8, 15), (2., 1.4, 42)] {
        let mut shadow = Paint::default();
        shadow.set_color_rgba8(12, 16, 28, a);
        pix.stroke_path(
            &path,
            &shadow,
            &Stroke {
                width,
                ..Stroke::default()
            },
            tr.pre_translate(0., dy),
            None,
        );
    }
    let arrow = LinearGradient::new(
        Point::from_xy(-2., -4.),
        Point::from_xy(11., 17.),
        vec![
            GradientStop::new(0., color([110, 116, 134])),
            GradientStop::new(0.18, color([65, 70, 85])),
            GradientStop::new(1., color([20, 23, 32])),
        ],
        SpreadMode::Pad,
        Transform::identity(),
    )
    .expect("distinct cursor stops");
    paint(pix, &path, arrow, tr);
    let mut outline = Paint::default();
    outline.set_color_rgba8(255, 255, 255, if light { 74 } else { 144 });
    pix.stroke_path(
        &path,
        &outline,
        &Stroke {
            width: 0.9,
            ..Stroke::default()
        },
        tr,
        None,
    );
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
