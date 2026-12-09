use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// One captured monitor. Shots are stored sorted by virtual-desktop position;
/// the overlay windows and live capture streams use the same sorted index, so
/// every index means the same physical monitor in all three subsystems.
pub struct Shot {
    /// Platform display id (CGDirectDisplayID on macOS, HMONITOR on Windows).
    /// The live streams key their frames by the same value, which makes the
    /// pairing independent of enumeration order.
    pub monitor_id: u32,
    pub width: u32,
    pub height: u32,
    /// Top-down RGBA8 pixels, four bytes per pixel. Both the frozen shot and
    /// the live frames are consumed with the same y-down, RGBA-or-BGRA
    /// convention in the shader, so a resolution change only reallocates the
    /// texture — it can never flip orientation or channels.
    ///
    /// A monitor whose capture failed still occupies a slot, but with
    /// `width == height == 0` and an empty buffer. Keeping the slot (instead of
    /// dropping the entry) preserves 1:1 index alignment with the overlays, so
    /// a failed monitor can never make another monitor's overlay borrow the
    /// wrong screen's pixels. The frontend treats a zero-size shot as the
    /// deep-space fallback.
    pub rgba: Vec<u8>,
}

#[derive(Default)]
pub struct Shots(pub Mutex<Vec<Shot>>);

/// Expected tightly-packed RGBA byte length for an image, or `None` on
/// overflow. Used to reject a truncated screenshot before it reaches the GPU.
fn expected_rgba_len(width: u32, height: u32) -> Option<usize> {
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
}

impl Shot {
    /// Placeholder for a monitor whose screenshot could not be taken. It keeps
    /// the monitor's index occupied so the overlays stay aligned, while the
    /// zero dimensions tell the frontend to render the starfield fallback.
    fn unavailable(monitor_id: u32) -> Shot {
        Shot {
            monitor_id,
            width: 0,
            height: 0,
            rgba: Vec::new(),
        }
    }

    /// Whether this slot holds real pixels (as opposed to a failed placeholder).
    fn is_available(&self) -> bool {
        self.width > 0 && self.height > 0 && !self.rgba.is_empty()
    }
}

/// Canonical monitor order: sort by virtual-desktop position (x, then y).
/// `capture_all`, `spawn_overlays` and the live session all use this exact
/// ordering, which is what keeps their index spaces aligned even when the
/// platform enumerates displays in a different order each time.
fn sort_key(x: i32, y: i32) -> (i32, i32) {
    (x, y)
}

/// Capture every monitor. On macOS this needs the Screen Recording permission;
/// without it every entry is a zero-size placeholder and the overlays fall back
/// to rendering the hole over deep space instead of the desktop.
///
/// One entry per enumerated monitor is *always* produced, in sorted-by-position
/// order — a monitor whose screenshot failed gets a zero-size placeholder, not
/// a skipped entry. That keeps the returned ids, the stored shots and the
/// overlay windows the same length with the same index meaning, which is what
/// prevents a failed capture from shifting every later monitor onto the wrong
/// screen. The returned ids are the shared index space for screenshots,
/// overlay windows and live capture streams.
pub fn capture_all(app: &AppHandle) -> Vec<u32> {
    let mut shots = Vec::new();
    let mut display_ids = Vec::new();
    match xcap::Monitor::all() {
        Ok(mut monitors) => {
            monitors.sort_by_key(|m| sort_key(m.x().unwrap_or(0), m.y().unwrap_or(0)));
            for m in monitors {
                let monitor_id = m.id().unwrap_or(0);
                // Reserve the index up front so a failed capture still lines up
                // with the overlay window at this position.
                display_ids.push(monitor_id);

                let shot = match m.capture_image() {
                    Ok(img) => {
                        let (width, height) = (img.width(), img.height());
                        let rgba = img.into_raw();
                        // Verify the pixel buffer against the advertised
                        // dimensions before storing it. A truncated buffer
                        // would otherwise upload as a partial texture and show
                        // up as a stretched desktop; treat it like a failed
                        // capture (placeholder) rather than keeping bad pixels.
                        if expected_rgba_len(width, height) != Some(rgba.len()) {
                            eprintln!(
                                "holedeep: truncated screenshot {width}x{height} ({} bytes)",
                                rgba.len()
                            );
                            Shot::unavailable(monitor_id)
                        } else {
                            Shot {
                                monitor_id,
                                width,
                                height,
                                rgba,
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!("holedeep: monitor {monitor_id} capture failed: {e}");
                        Shot::unavailable(monitor_id)
                    }
                };
                shots.push(shot);
            }
        }
        Err(e) => eprintln!("holedeep: monitor enumeration failed: {e}"),
    }
    *app.state::<Shots>().0.lock().unwrap() = shots;
    display_ids
}

pub fn clear(app: &AppHandle) {
    app.state::<Shots>().0.lock().unwrap().clear();
}

/// Number of frozen shots currently held. Used by tests to verify that shots
/// are released when a break ends instead of lingering across rounds.
#[tauri::command]
pub fn screenshot_count(shots: tauri::State<'_, Shots>) -> usize {
    shots.0.lock().unwrap().len()
}

/// Raw IPC response: 12-byte header (monitor id, width, height as u32 LE) +
/// RGBA pixels. Raw bytes skip both PNG encode/decode and JSON serialization —
/// a 5K Retina frame moves in one memcpy-ish hop. The id in the header lets the
/// overlay confirm it received its own monitor's pixels.
#[tauri::command]
pub fn get_screenshot(
    index: usize,
    shots: tauri::State<'_, Shots>,
) -> Result<tauri::ipc::Response, String> {
    let shots = shots.0.lock().unwrap();
    let s = shots
        .get(index)
        .ok_or_else(|| format!("no screenshot captured for monitor {index}"))?;
    // A placeholder slot means this monitor's capture failed; surface it as an
    // error so the overlay's catch block selects the starfield fallback rather
    // than uploading an empty buffer.
    if !s.is_available() {
        return Err(format!(
            "screenshot unavailable for monitor {} (id {})",
            index, s.monitor_id
        ));
    }
    let mut buf = Vec::with_capacity(12 + s.rgba.len());
    buf.extend_from_slice(&s.monitor_id.to_le_bytes());
    buf.extend_from_slice(&s.width.to_le_bytes());
    buf.extend_from_slice(&s.height.to_le_bytes());
    buf.extend_from_slice(&s.rgba);
    Ok(tauri::ipc::Response::new(buf))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sort_order_is_left_to_right_then_top_to_bottom() {
        let mut points = vec![(0, 1080), (1920, 0), (-1920, 0), (0, 0)];
        points.sort_by_key(|(x, y)| sort_key(*x, *y));
        assert_eq!(points, vec![(-1920, 0), (0, 0), (0, 1080), (1920, 0)]);
    }

    #[test]
    fn rgba_length_follows_tight_packing_and_rejects_truncation() {
        // 4K RGBA: 3840 * 2160 * 4 bytes, no row padding
        assert_eq!(expected_rgba_len(3840, 2160), Some(3840 * 2160 * 4));
        // one byte short of a full frame fails the equality used in capture_all
        assert_ne!(expected_rgba_len(3840, 2160), Some(3840 * 2160 * 4 - 1));
        assert_eq!(expected_rgba_len(0, 0), Some(0));
    }

    #[test]
    fn shot_carries_its_monitor_id_for_index_free_pairing() {
        let shot = Shot {
            monitor_id: 4242,
            width: 2,
            height: 1,
            rgba: vec![0u8; 2 * 4],
        };
        assert_eq!(shot.monitor_id, 4242);
        assert_eq!(
            expected_rgba_len(shot.width, shot.height),
            Some(shot.rgba.len())
        );
        assert!(shot.is_available());
    }

    #[test]
    fn failed_capture_placeholder_keeps_index_alignment() {
        // A failed monitor still occupies its slot and carries its own id, so
        // the later monitors don't shift onto the wrong overlay.
        let mut shots = Vec::new();
        for (id, ok) in [(10u32, true), (20u32, false), (30u32, true)] {
            shots.push(if ok {
                Shot {
                    monitor_id: id,
                    width: 1,
                    height: 1,
                    rgba: vec![0u8; 4],
                }
            } else {
                Shot::unavailable(id)
            });
        }
        // every monitor present exactly once, in order — no index shift
        assert_eq!(
            shots.iter().map(|s| s.monitor_id).collect::<Vec<_>>(),
            vec![10, 20, 30]
        );
        assert!(shots[0].is_available());
        assert!(!shots[1].is_available());
        assert!(shots[2].is_available());
        // the placeholder is still addressable by its own index and reports
        // zero dimensions that the frontend maps to the starfield fallback
        assert_eq!(shots[1].width, 0);
        assert!(shots[1].rgba.is_empty());
    }
}
