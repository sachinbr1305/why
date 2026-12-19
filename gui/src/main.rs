#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use eframe::egui::{self, Color32, Margin, RichText, Rounding, Stroke, Vec2};
use std::path::{Path, PathBuf};
use std::process::Command;

// Apple-inspired calm dark palette matching docs/why-logo.svg
const BG_CANVAS: Color32 = Color32::from_rgb(11, 18, 32);
const BG_SIDEBAR: Color32 = Color32::from_rgb(16, 24, 40);
const BG_CARD: Color32 = Color32::from_rgb(23, 34, 53);
const BG_CARD_HOVER: Color32 = Color32::from_rgb(30, 44, 68);
const BORDER_SUBTLE: Color32 = Color32::from_rgb(38, 52, 77);
const TEXT_PRIMARY: Color32 = Color32::from_rgb(236, 241, 248);
const TEXT_MUTED: Color32 = Color32::from_rgb(148, 163, 184);
const TEXT_DIM: Color32 = Color32::from_rgb(100, 116, 139);
const ACCENT_CYAN: Color32 = Color32::from_rgb(56, 189, 248);
const ACCENT_VIOLET: Color32 = Color32::from_rgb(167, 139, 250);
const ACCENT_EMERALD: Color32 = Color32::from_rgb(52, 211, 153);
const ACCENT_AMBER: Color32 = Color32::from_rgb(251, 191, 36);
const ACCENT_ROSE: Color32 = Color32::from_rgb(251, 113, 133);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Recap,
    Audit,
    History,
    Search,
    Blame,
    Doctor,
}

impl Tab {
    const ALL: [Tab; 6] = [
        Tab::Recap,
        Tab::Audit,
        Tab::History,
        Tab::Search,
        Tab::Blame,
        Tab::Doctor,
    ];

    fn label(self) -> &'static str {
        match self {
            Tab::Recap => "Recap",
            Tab::Audit => "Git Audit",
            Tab::History => "History",
            Tab::Search => "Search",
            Tab::Blame => "Line Blame",
            Tab::Doctor => "Doctor & Hooks",
        }
    }

    fn subtitle(self) -> &'static str {
        match self {
            Tab::Recap => "What agents did while you were away",
            Tab::Audit => "Commits and Why-Change trailer verification",
            Tab::History => "Decisions and immutable change capsules",
            Tab::Search => "Find why a concept or symbol exists",
            Tab::Blame => "Trace any file:line to its commit and decision",
            Tab::Doctor => "Guardrails, store health, secret scan & hooks",
        }
    }
}

struct WhyApp {
    repo_path: String,
    tab: Tab,
    since_window: String,
    search_query: String,
    blame_target: String,
    audit_range: String,
    selected_ref: String,
    main_output: String,
    inspector_output: String,
    inspector_diff_mode: bool,
    status_line: String,
    status_ok: bool,
}

impl WhyApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        apply_apple_dark_theme(&cc.egui_ctx);
        let default_repo = std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .display()
            .to_string();
        let mut app = Self {
            repo_path: default_repo,
            tab: Tab::Recap,
            since_window: "24h".to_string(),
            search_query: String::new(),
            blame_target: String::new(),
            audit_range: String::new(),
            selected_ref: String::new(),
            main_output: String::new(),
            inspector_output: String::new(),
            inspector_diff_mode: true,
            status_line: "Ready".to_string(),
            status_ok: true,
        };
        app.refresh_current_tab();
        app
    }

    fn run_why(&self, args: &[&str]) -> (bool, String) {
        let root = Path::new(self.repo_path.trim());
        if !root.exists() {
            return (false, format!("Directory does not exist: {}", root.display()));
        }

        // Prefer local repo bin/why.js when running inside/near the `why` project,
        // otherwise fall back to `why` installed on PATH.
        let local_cli = root.join("bin").join("why.js");
        let output = if local_cli.exists() {
            Command::new("node")
                .arg(&local_cli)
                .args(args)
                .current_dir(root)
                .output()
        } else {
            let exe = if cfg!(windows) { "why.cmd" } else { "why" };
            Command::new(exe)
                .args(args)
                .current_dir(root)
                .output()
                .or_else(|_| Command::new("why").args(args).current_dir(root).output())
        };

        match output {
            Ok(out) => {
                let mut combined = String::new();
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                if !stdout.trim().is_empty() {
                    combined.push_str(&stdout);
                }
                if !stderr.trim().is_empty() {
                    if !combined.is_empty() {
                        combined.push('\n');
                    }
                    combined.push_str(&stderr);
                }
                if combined.trim().is_empty() {
                    combined.push_str("(no output)");
                }
                (out.status.success(), combined.trim_end().to_string())
            }
            Err(err) => (
                false,
                format!("Could not invoke why CLI: {err}\n\nMake sure Node.js 20+ and `why` are available on PATH."),
            ),
        }
    }

    fn refresh_current_tab(&mut self) {
        let (ok, out) = match self.tab {
            Tab::Recap => self.run_why(&["recap", "--since", self.since_window.trim()]),
            Tab::Audit => {
                if self.audit_range.trim().is_empty() {
                    self.run_why(&["audit"])
                } else {
                    self.run_why(&["audit", self.audit_range.trim()])
                }
            }
            Tab::History => self.run_why(&["log", "--limit", "50"]),
            Tab::Search => {
                let q = self.search_query.trim();
                if q.is_empty() {
                    (true, "Enter a keyword, symbol, or decision term above to search.".to_string())
                } else {
                    self.run_why(&["search", q])
                }
            }
            Tab::Blame => {
                let target = self.blame_target.trim();
                if target.is_empty() {
                    (true, "Enter a file or file:line (for example src/cli.js:24).".to_string())
                } else {
                    self.run_why(&["blame", target])
                }
            }
            Tab::Doctor => {
                let (d_ok, doctor) = self.run_why(&["doctor"]);
                let (_, hooks) = self.run_why(&["hooks", "status"]);
                (d_ok, format!("{doctor}\n\n--- Git Hooks ---\n{hooks}"))
            }
        };
        self.status_ok = ok;
        self.status_line = if ok {
            format!("Updated {}", self.tab.label())
        } else {
            format!("{} returned an issue", self.tab.label())
        };
        self.main_output = out;
    }

    fn inspect_ref(&mut self, reference: &str) {
        let trimmed = reference.trim();
        if trimmed.is_empty() {
            return;
        }
        self.selected_ref = trimmed.to_string();
        let (ok, out) = if self.inspector_diff_mode {
            self.run_why(&["show", trimmed, "--diff"])
        } else {
            self.run_why(&["show", trimmed])
        };
        self.status_ok = ok;
        self.status_line = format!("Inspected {trimmed}");
        self.inspector_output = out;
    }
}

impl eframe::App for WhyApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        // Left navigation sidebar (calm macOS-style source list)
        egui::SidePanel::left("sidebar")
            .exact_width(228.0)
            .resizable(false)
            .frame(
                egui::Frame::none()
                    .fill(BG_SIDEBAR)
                    .inner_margin(Margin::symmetric(14.0, 18.0))
                    .stroke(Stroke::new(1.0, BORDER_SUBTLE)),
            )
            .show(ctx, |ui| {
                // Brand header
                ui.horizontal(|ui| {
                    let (rect, _) = ui.allocate_exact_size(Vec2::splat(30.0), egui::Sense::hover());
                    draw_mini_logo(ui.painter(), rect);
                    ui.add_space(4.0);
                    ui.vertical(|ui| {
                        ui.label(RichText::new("why").size(19.0).strong().color(TEXT_PRIMARY));
                        ui.label(RichText::new("Git Provenance").size(11.0).color(TEXT_DIM));
                    });
                });

                ui.add_space(22.0);
                ui.label(RichText::new("VIEWS").size(10.5).strong().color(TEXT_DIM));
                ui.add_space(6.0);

                for tab in Tab::ALL {
                    let selected = self.tab == tab;
                    let fill = if selected { BG_CARD_HOVER } else { Color32::TRANSPARENT };
                    let text_col = if selected { TEXT_PRIMARY } else { TEXT_MUTED };
                    let stroke = if selected {
                        Stroke::new(1.0, Color32::from_rgb(56, 78, 112))
                    } else {
                        Stroke::NONE
                    };
                    let btn = egui::Button::new(RichText::new(tab.label()).size(14.0).color(text_col))
                        .fill(fill)
                        .stroke(stroke)
                        .rounding(Rounding::same(9.0))
                        .min_size(Vec2::new(ui.available_width(), 34.0));
                    if ui.add(btn).clicked() && self.tab != tab {
                        self.tab = tab;
                        self.refresh_current_tab();
                    }
                    ui.add_space(3.0);
                }

                ui.with_layout(egui::Layout::bottom_up(egui::Align::LEFT), |ui| {
                    ui.label(
                        RichText::new("Local-first · zero telemetry")
                            .size(11.0)
                            .color(TEXT_DIM),
                    );
                    ui.add_space(8.0);
                    let dot_col = if self.status_ok { ACCENT_EMERALD } else { ACCENT_AMBER };
                    ui.horizontal(|ui| {
                        let (r, _) = ui.allocate_exact_size(Vec2::splat(8.0), egui::Sense::hover());
                        ui.painter().circle_filled(r.center(), 4.0, dot_col);
                        ui.label(RichText::new(&self.status_line).size(11.5).color(TEXT_MUTED));
                    });
                });
            });

        // Top toolbar with repository path and primary action
        egui::TopBottomPanel::top("toolbar")
            .frame(
                egui::Frame::none()
                    .fill(BG_CANVAS)
                    .inner_margin(Margin::symmetric(22.0, 14.0))
                    .stroke(Stroke::new(1.0, BORDER_SUBTLE)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.vertical(|ui| {
                        ui.label(RichText::new(self.tab.label()).size(22.0).strong().color(TEXT_PRIMARY));
                        ui.label(RichText::new(self.tab.subtitle()).size(12.5).color(TEXT_MUTED));
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if pill_button(ui, "Refresh", ACCENT_CYAN).clicked() {
                            self.refresh_current_tab();
                        }
                        if self.tab == Tab::Doctor {
                            if pill_button(ui, "Install Hooks", ACCENT_VIOLET).clicked() {
                                let (ok, msg) = self.run_why(&["hooks", "install"]);
                                self.status_ok = ok;
                                self.status_line = if ok { "Hooks installed".into() } else { "Hook install issue".into() };
                                self.inspector_output = msg;
                                self.refresh_current_tab();
                            }
                        }
                        ui.add_space(8.0);
                        ui.add(
                            egui::TextEdit::singleline(&mut self.repo_path)
                                .desired_width(300.0)
                                .hint_text("Repository path…"),
                        );
                        ui.label(RichText::new("Repo:").size(12.5).color(TEXT_DIM));
                    });
                });
            });

        // Main split workspace: left list/output + right inspector pane
        egui::CentralPanel::default()
            .frame(egui::Frame::none().fill(BG_CANVAS).inner_margin(Margin::same(20.0)))
            .show(ctx, |ui| {
                ui.columns(2, |cols| {
                    // Left column: active view controls + structured output
                    let left = &mut cols[0];
                    card_frame().show(left, |ui| {
                        ui.set_min_height(ui.available_height());
                        match self.tab {
                            Tab::Recap => {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new("Window:").color(TEXT_MUTED));
                                    for preset in ["24h", "7d", "30d"] {
                                        let active = self.since_window == preset;
                                        if ui.selectable_label(active, preset).clicked() {
                                            self.since_window = preset.to_string();
                                            self.refresh_current_tab();
                                        }
                                    }
                                });
                            }
                            Tab::Audit => {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new("Range:").color(TEXT_MUTED));
                                    let resp = ui.add(
                                        egui::TextEdit::singleline(&mut self.audit_range)
                                            .desired_width(180.0)
                                            .hint_text("e.g. origin/main..HEAD"),
                                    );
                                    if resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
                                        self.refresh_current_tab();
                                    }
                                    if ui.button("Run Audit").clicked() {
                                        self.refresh_current_tab();
                                    }
                                    if ui.button("Strict Check").clicked() {
                                        let (ok, out) = if self.audit_range.trim().is_empty() {
                                            self.run_why(&["audit", "--strict"])
                                        } else {
                                            self.run_why(&["audit", self.audit_range.trim(), "--strict"])
                                        };
                                        self.status_ok = ok;
                                        self.status_line = if ok { "Strict audit passed".into() } else { "Strict audit failed".into() };
                                        self.main_output = out;
                                    }
                                });
                            }
                            Tab::Search => {
                                ui.horizontal(|ui| {
                                    let resp = ui.add(
                                        egui::TextEdit::singleline(&mut self.search_query)
                                            .desired_width(ui.available_width() - 90.0)
                                            .hint_text("Search decisions, requests, remarks, paths…"),
                                    );
                                    if (resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)))
                                        || ui.button("Search").clicked()
                                    {
                                        self.refresh_current_tab();
                                    }
                                });
                            }
                            Tab::Blame => {
                                ui.horizontal(|ui| {
                                    let resp = ui.add(
                                        egui::TextEdit::singleline(&mut self.blame_target)
                                            .desired_width(ui.available_width() - 80.0)
                                            .hint_text("src/api.js:12"),
                                    );
                                    if (resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)))
                                        || ui.button("Blame").clicked()
                                    {
                                        self.refresh_current_tab();
                                    }
                                });
                            }
                            Tab::History | Tab::Doctor => {}
                        }

                        ui.add_space(10.0);
                        ui.separator();
                        ui.add_space(8.0);
                        egui::ScrollArea::vertical().id_salt("main_scroll").show(ui, |ui| {
                            render_colored_lines(ui, &self.main_output);
                        });
                    });

                    // Right column: Inspector for any D-ID, C-ID, or Git ref
                    let right = &mut cols[1];
                    card_frame().show(right, |ui| {
                        ui.set_min_height(ui.available_height());
                        ui.horizontal(|ui| {
                            ui.label(RichText::new("Inspector").size(15.0).strong().color(TEXT_PRIMARY));
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                ui.checkbox(&mut self.inspector_diff_mode, "Include net diff");
                            });
                        });
                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            let resp = ui.add(
                                egui::TextEdit::singleline(&mut self.selected_ref)
                                    .desired_width(ui.available_width() - 170.0)
                                    .hint_text("HEAD, C-ID, D-ID, or commit SHA"),
                            );
                            if (resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)))
                                || ui.button("Inspect").clicked()
                            {
                                let r = self.selected_ref.clone();
                                self.inspect_ref(&r);
                            }
                            if ui.button("HEAD").clicked() {
                                self.inspect_ref("HEAD");
                            }
                        });
                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            let r = self.selected_ref.trim().to_string();
                            if ui.add_enabled(r.starts_with("C-"), egui::Button::new("Verify")).clicked() {
                                let (ok, msg) = self.run_why(&["verify", &r]);
                                self.status_ok = ok;
                                self.status_line = if ok { "Capsule verified".into() } else { "Verify failed".into() };
                                self.inspector_output = msg;
                            }
                            if ui.add_enabled(r.starts_with("C-"), egui::Button::new("Mark Reviewed")).clicked() {
                                let (ok, msg) = self.run_why(&["review", "mark", &r]);
                                self.status_ok = ok;
                                self.status_line = if ok { "Acknowledged".into() } else { "Ack failed".into() };
                                self.inspector_output = msg;
                            }
                            if ui.add_enabled(!r.is_empty(), egui::Button::new("PR Markdown")).clicked() {
                                let (_, md) = self.run_why(&["show", &r, "--diff", "--format", "md"]);
                                self.inspector_output = md;
                                self.status_ok = true;
                                self.status_line = "Rendered PR Markdown".into();
                            }
                        });
                        ui.add_space(10.0);
                        ui.separator();
                        ui.add_space(8.0);
                        egui::ScrollArea::vertical().id_salt("inspector_scroll").show(ui, |ui| {
                            if self.inspector_output.is_empty() {
                                ui.label(
                                    RichText::new("Select HEAD or enter any C-ID, D-ID, or commit SHA to inspect its rationale, linked decisions, and net Git diff.")
                                        .color(TEXT_DIM),
                                );
                            } else {
                                render_colored_lines(ui, &self.inspector_output);
                            }
                        });
                    });
                });
            });
    }
}

fn render_colored_lines(ui: &mut egui::Ui, text: &str) {
    for line in text.lines() {
        let color = if line.starts_with('+') && !line.starts_with("+++") {
            ACCENT_EMERALD
        } else if line.starts_with('-') && !line.starts_with("---") {
            ACCENT_ROSE
        } else if line.starts_with("@@") || line.starts_with("diff --git") {
            ACCENT_CYAN
        } else if line.contains("[verified]") || line.contains("[acknowledged/current]") {
            ACCENT_EMERALD
        } else if line.contains("[mismatch]") || line.contains("[missing") || line.contains("stale") {
            ACCENT_AMBER
        } else if line.contains("Warning:") || line.contains("warning:") {
            ACCENT_ROSE
        } else if line.starts_with('#') || line.starts_with("Goal:") || line.starts_with("Why-Change:") {
            ACCENT_VIOLET
        } else {
            TEXT_PRIMARY
        };
        ui.label(RichText::new(line).monospace().size(12.5).color(color));
    }
}

fn card_frame() -> egui::Frame {
    egui::Frame::none()
        .fill(BG_CARD)
        .stroke(Stroke::new(1.0, BORDER_SUBTLE))
        .rounding(Rounding::same(14.0))
        .inner_margin(Margin::same(16.0))
}

fn pill_button(ui: &mut egui::Ui, label: &str, accent: Color32) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).size(12.5).strong().color(accent))
        .fill(Color32::from_rgba_unmultiplied(accent.r(), accent.g(), accent.b(), 28))
        .stroke(Stroke::new(1.0, accent))
        .rounding(Rounding::same(18.0));
    ui.add(btn)
}

fn draw_mini_logo(painter: &egui::Painter, rect: egui::Rect) {
    painter.rect_filled(rect, Rounding::same(8.0), Color32::from_rgb(20, 32, 54));
    painter.rect_stroke(rect, Rounding::same(8.0), Stroke::new(1.0, BORDER_SUBTLE));
    let x = rect.left() + rect.width() * 0.34;
    let top = rect.top() + rect.height() * 0.28;
    let bot = rect.top() + rect.height() * 0.72;
    painter.line_segment([egui::pos2(x, top), egui::pos2(x, bot)], Stroke::new(2.0, TEXT_DIM));
    painter.circle_filled(egui::pos2(x, top), 3.2, ACCENT_CYAN);
    painter.circle_filled(egui::pos2(x, bot), 3.2, ACCENT_EMERALD);
    painter.circle_filled(
        egui::pos2(rect.left() + rect.width() * 0.66, rect.top() + rect.height() * 0.68),
        2.8,
        ACCENT_VIOLET,
    );
}

fn apply_apple_dark_theme(ctx: &egui::Context) {
    let mut visuals = egui::Visuals::dark();
    visuals.panel_fill = BG_CANVAS;
    visuals.window_fill = BG_CARD;
    visuals.widgets.noninteractive.bg_fill = BG_CARD;
    visuals.widgets.inactive.bg_fill = BG_CARD_HOVER;
    visuals.widgets.inactive.rounding = Rounding::same(8.0);
    visuals.widgets.hovered.rounding = Rounding::same(8.0);
    visuals.widgets.active.rounding = Rounding::same(8.0);
    visuals.selection.bg_fill = Color32::from_rgba_unmultiplied(56, 189, 248, 60);
    ctx.set_visuals(visuals);
}

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1320.0, 820.0])
            .with_min_inner_size([960.0, 620.0])
            .with_title("why — Git Provenance"),
        ..Default::default()
    };
    eframe::run_native("why", options, Box::new(|cc| Ok(Box::new(WhyApp::new(cc)))))
}
