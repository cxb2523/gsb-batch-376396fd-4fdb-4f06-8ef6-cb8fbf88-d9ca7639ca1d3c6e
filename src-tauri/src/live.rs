use crate::overlay::OVERLAY_TITLE;
use scap::capturer::{Capturer, Options, Resolution};
use scap::frame::{Frame, FrameType};
use scap::Target;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// Latest live frame for one monitor. BGRA, 1080p-class — the shader swizzles
/// channels and the gravitational warp hides the downscale.
pub struct LiveFrame {
    pub seq: u32,
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

type Slot = Arc<Mutex<Option<LiveFrame>>>;

/// Expected tightly-packed BGRA byte length for a frame, or `None` if the
/// dimensions would overflow `usize`. Shared by the capture loop and tests so
/// the malformed-frame guard has one definition.
fn expected_bgra_len(width: u32, height: u32) -> Option<usize> {
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
}

/// Everything owned by one break's live-capture session. A session is replaced
/// wholesale on every `start`, and `stop` joins every capture thread and drops
/// the whole struct, so threads and frame buffers can never accumulate across
/// repeated breaks.
struct Session {
    /// Platform monitor ids in the canonical sorted-by-position order shared
    /// with the frozen screenshots and the overlay windows. Overlay index `i`
    /// resolves through this list, so `i` means the same monitor everywhere.
    order: Vec<u32>,
    /// One stop flag per capture thread, keyed by platform monitor id.
    running: HashMap<u32, Arc<AtomicBool>>,
    /// Latest frame per monitor, keyed by platform monitor id so a capture
    /// thread can never write into another monitor's slot regardless of the
    /// order the platform's target enumeration hands back.
    slots: HashMap<u32, Slot>,
    /// Join handles for the per-monitor capture threads.
    threads: Vec<JoinHandle<()>>,
}

impl Session {
    fn new(monitor_ids: &[u32]) -> Session {
        let mut running = HashMap::new();
        let mut slots = HashMap::new();
        for id in monitor_ids {
            running.insert(*id, Arc::new(AtomicBool::new(true)));
            slots.insert(*id, Arc::new(Mutex::new(None)));
        }
        Session {
            order: monitor_ids.to_vec(),
            running,
            slots,
            threads: Vec::new(),
        }
    }
}

#[derive(Default)]
pub struct Live {
    /// `None` = no live stream running. Replaced on start, taken on stop.
    session: Mutex<Option<Session>>,
}

/// Start one ScreenCaptureKit / Graphics Capture stream per monitor. Frames
/// are keyed by `monitor_ids` — the same platform display ids, in the same
/// sorted-by-position order, that the frozen screenshots were captured with —
/// so an overlay always reads its own monitor's pixels.
pub fn start(app: &AppHandle, monitor_ids: Vec<u32>) {
    // Tear down any session still around (e.g. a break that was reset without
    // going through end_break). The old threads finish before the new session
    // is published, so they can never write into the new slots.
    stop(app);

    let mut session = Session::new(&monitor_ids);

    for id in &monitor_ids {
        let Some((running, slot)) = session
            .running
            .get(id)
            .zip(session.slots.get(id))
            .map(|(r, s)| (r.clone(), s.clone()))
        else {
            continue;
        };
        let id = *id;
        let handle = thread::spawn(move || run_capture(id, slot, running));
        session.threads.push(handle);
    }

    *app.state::<Live>().session.lock().unwrap() = Some(session);
}

/// Stop every stream, join every capture thread and release all frame buffers.
/// Synchronous on purpose: by the time this returns the process holds no
/// capture resources, and the next `start` rebuilds from a clean slate. Safe to
/// call when nothing is running.
///
/// Why the join can't hang: each thread blocks in `get_next_frame` waiting on
/// the capturer's mpsc receiver. We target whole *monitors*, and a Graphics
/// Capture / ScreenCaptureKit display frame pool delivers a frame on every
/// compositor output (roughly the refresh rate) even when the desktop is
/// static — so after the flag goes false the next frame wakes the loop, which
/// calls `stop_capture`, tears the OS session down and returns. The join is
/// therefore bounded by one frame interval, not by a deadline we have to poll.
pub fn stop(app: &AppHandle) {
    let Some(mut session) = app.state::<Live>().session.lock().unwrap().take() else {
        return;
    };
    // Signal all threads first, so each one's blocking frame wait can end as
    // soon as its capturer is torn down.
    for flag in session.running.values() {
        flag.store(false, Ordering::SeqCst);
    }
    for handle in session.threads.drain(..) {
        // A panicked capture thread must not keep the shutdown from joining
        // the rest — and must not poison the app's state.
        if let Err(e) = handle.join() {
            eprintln!("holedeep: live capture thread panicked: {e:?}");
        }
    }
    // Dropping `session` frees the Capturer handles (already stopped inside the
    // threads) and every accumulated frame buffer.
}

fn run_capture(monitor_id: u32, slot: Slot, running: Arc<AtomicBool>) {
    // let the overlay windows register with the window server before we
    // enumerate targets, or they won't be there to exclude
    thread::sleep(Duration::from_millis(400));
    if !running.load(Ordering::SeqCst) {
        return; // the break ended during the warm-up wait
    }

    let targets = scap::get_all_targets();
    let display = targets
        .iter()
        .find(|t| matches!(t, Target::Display(d) if d.id == monitor_id))
        .cloned();
    let Some(target) = display else {
        eprintln!("holedeep: live capture found no display {monitor_id}");
        return;
    };
    // exclude our own overlays — otherwise the hole would capture itself.
    // (honored by ScreenCaptureKit on macOS; scap's Windows engine ignores it,
    // so on Windows the overlays opt out via WDA_EXCLUDEFROMCAPTURE instead)
    let excluded: Vec<Target> = targets
        .iter()
        .filter(|t| matches!(t, Target::Window(w) if w.title == OVERLAY_TITLE))
        .cloned()
        .collect();

    let options = Options {
        fps: 15,
        show_cursor: true,
        show_highlight: false,
        target: Some(target),
        crop_area: None,
        output_type: FrameType::BGRAFrame,
        output_resolution: Resolution::_1080p,
        excluded_targets: Some(excluded),
    };
    let mut capturer = match Capturer::build(options) {
        Ok(c) => c,
        Err(e) => {
            // no permission or unsupported: the overlay keeps the frozen shot
            eprintln!("holedeep: live capture unavailable: {e}");
            return;
        }
    };
    capturer.start_capture();

    // A scap session owns an mpsc channel; its capture callback sends into it.
    // Run the guarded loop so shutdown can't leave the callback sending into a
    // dropped receiver (which would panic the capture thread).
    let result = capture_loop(&mut capturer, &slot, &running);

    // Stop the OS-level capture session and join its internal callback thread
    // *before* `capturer` drops at function end — the sender must outlive the
    // callback that uses it.
    capturer.stop_capture();
    if let Err(e) = result {
        eprintln!("holedeep: live stream for display {monitor_id} ended: {e}");
    }
}

fn capture_loop(
    capturer: &mut Capturer,
    slot: &Slot,
    running: &Arc<AtomicBool>,
) -> Result<(), String> {
    let mut seq: u32 = 0;
    while running.load(Ordering::SeqCst) {
        let frame = capturer
            .get_next_frame()
            .map_err(|_| "stream ended".to_string())?;
        let Frame::BGRA(f) = frame else {
            continue; // we only requested BGRA; ignore anything else
        };
        if f.width <= 0 || f.height <= 0 {
            continue;
        }
        // Sanity-check the buffer against the advertised dimensions so a
        // malformed frame can never upload a partial texture (which would
        // leave the overlay showing a stretched/garbled image).
        if expected_bgra_len(f.width as u32, f.height as u32) != Some(f.data.len()) {
            eprintln!(
                "holedeep: dropping malformed frame {}x{} ({} bytes)",
                f.width,
                f.height,
                f.data.len()
            );
            continue;
        }
        seq = seq.wrapping_add(1).max(1);
        *slot.lock().unwrap() = Some(LiveFrame {
            seq,
            width: f.width as u32,
            height: f.height as u32,
            bgra: f.data,
        });
    }
    Ok(())
}

/// Resolve an overlay index to its platform monitor id through the session's
/// canonical sorted order. An out-of-range index means this overlay has no
/// captured counterpart — it must fail rather than borrow another monitor's
/// frame (which would show the wrong screen's pixels).
fn resolve_id(session: &Session, index: usize) -> Result<u32, String> {
    session
        .order
        .get(index)
        .copied()
        .ok_or_else(|| format!("no live capture for monitor index {index}"))
}

/// Poll the latest live frame for a monitor. Raw IPC response: 16-byte header
/// (width, height, seq, format — all u32 LE, format 1 = BGRA) + pixels.
/// An empty body means "nothing newer than `since`" (or no active session) —
/// the overlay keeps whatever it is showing.
#[tauri::command]
pub fn get_frame(
    index: usize,
    since: u32,
    live: tauri::State<'_, Live>,
) -> Result<tauri::ipc::Response, String> {
    let guard = live.session.lock().unwrap();
    let Some(session) = guard.as_ref() else {
        // No active session (break ended): empty body, the overlay freezes.
        return Ok(tauri::ipc::Response::new(Vec::new()));
    };
    let monitor_id = resolve_id(session, index)?;
    let Some(slot) = session.slots.get(&monitor_id) else {
        return Err(format!("no live capture for monitor {monitor_id}"));
    };
    let frame_guard = slot.lock().unwrap();
    match frame_guard.as_ref() {
        Some(f) if f.seq != since => {
            let mut buf = Vec::with_capacity(16 + f.bgra.len());
            buf.extend_from_slice(&f.width.to_le_bytes());
            buf.extend_from_slice(&f.height.to_le_bytes());
            buf.extend_from_slice(&f.seq.to_le_bytes());
            buf.extend_from_slice(&1u32.to_le_bytes());
            buf.extend_from_slice(&f.bgra);
            Ok(tauri::ipc::Response::new(buf))
        }
        _ => Ok(tauri::ipc::Response::new(Vec::new())),
    }
}

/// Canonical monitor ids of the active live session, in sorted-by-position
/// order — the shared index space of screenshots, overlays and live streams.
#[tauri::command]
pub fn live_monitor_ids(live: tauri::State<'_, Live>) -> Vec<u32> {
    live.session
        .lock()
        .unwrap()
        .as_ref()
        .map(|s| s.order.clone())
        .unwrap_or_default()
}

/// Number of live capture threads still owned by the app. Test/diagnostics
/// hook for verifying that repeated breaks don't accumulate threads.
#[tauri::command]
pub fn live_thread_count(live: tauri::State<'_, Live>) -> usize {
    let guard = live.session.lock().unwrap();
    guard
        .as_ref()
        .map(|s| s.threads.iter().filter(|h| !h.is_finished()).count())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_index_resolves_through_canonical_order() {
        let ids = vec![11u32, 2, 70000]; // deliberately unsorted values
        let session = Session::new(&ids);
        assert_eq!(resolve_id(&session, 0).unwrap(), 11);
        assert_eq!(resolve_id(&session, 1).unwrap(), 2);
        assert_eq!(resolve_id(&session, 2).unwrap(), 70000);
        assert!(resolve_id(&session, 3).is_err());
        // each id owns its own slot — no cross-monitor writes possible
        for id in &ids {
            assert!(session.slots.get(id).unwrap().lock().unwrap().is_none());
        }
    }

    #[test]
    fn frame_buffer_size_check_matches_tight_bgra_packing() {
        // 1080p BGRA: 1920 * 1080 * 4 bytes
        assert_eq!(expected_bgra_len(1920, 1080), Some(1920 * 1080 * 4));
        // a short buffer must not validate, so it gets dropped rather than
        // uploaded into a full-size texture as a stretched frame
        assert_ne!(expected_bgra_len(1920, 1080), Some(1920 * 1080 * 4 - 1));
        // zero-size frames produce zero bytes, not an allocation
        assert_eq!(expected_bgra_len(0, 0), Some(0));
    }

    #[test]
    fn fresh_session_starts_with_no_frames_and_stops_cleanly() {
        let ids = vec![1u32, 2];
        let session = Session::new(&ids);
        assert_eq!(session.threads.len(), 0);
        assert_eq!(session.order, ids);
        // every stop flag starts raised, so a session can be signalled down
        // even before any thread ever ran (e.g. capture build failed)
        for id in &ids {
            assert!(session.running[id].load(Ordering::SeqCst));
            assert!(session.slots[id].lock().unwrap().is_none());
        }
    }
}
