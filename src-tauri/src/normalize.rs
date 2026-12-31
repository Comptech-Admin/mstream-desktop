//! Loudness measurement for volume normalization.
//!
//! The app measures each song once: its integrated loudness (EBU R128, in
//! LUFS) and its true peak (in dBFS). The gain takes the song to `TARGET_LUFS`,
//! but a boost never pushes the true peak above `PEAK_CEILING_DB`. The caller
//! caches the result; this module only decodes and measures one local file.

use std::fs::File;
use std::io::ErrorKind;
use std::path::Path;

use ebur128::{EbuR128, Mode};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// Every normalized song aims at this integrated loudness, in LUFS.
/// Streaming services use about -14 LUFS; -16 is a little gentler.
pub const TARGET_LUFS: f64 = -16.0;
/// A boost never lets the true peak of a song go above this level, in dBFS.
pub const PEAK_CEILING_DB: f64 = -1.0;
/// Quiet songs get at most this much boost, in dB.
const MAX_BOOST_DB: f64 = 24.0;
/// Loud songs get at most this much cut, in dB.
const MAX_CUT_DB: f64 = 60.0;
/// Changes smaller than this are skipped, in dB.
const NEUTRAL_BELOW_DB: f64 = 0.2;

/// Result of measuring one decoded audio file.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Measurement {
    /// Integrated loudness in LUFS. Negative infinity for digital silence.
    pub loudness_lufs: f64,
    /// Highest true peak over all channels, in dBFS.
    pub peak_dbfs: f64,
    /// Volume change to apply at playback, in dB. Zero means "leave as is".
    pub gain_db: f64,
    /// Decoded audio length, in seconds.
    pub seconds: f64,
}

/// Gain that brings `loudness_lufs` to `TARGET_LUFS`.
///
/// A cut (negative gain) is always safe: it moves the peak down too. A boost
/// (positive gain) is limited by the headroom under `PEAK_CEILING_DB`, so the
/// sound does not clip. Silence or bad numbers give 0 dB.
pub fn normalized_gain_db(loudness_lufs: f64, peak_dbfs: f64) -> f64 {
    // ebur128 reports -inf for digital silence and for tracks with no block
    // above its gate. There is nothing to normalize there.
    if !loudness_lufs.is_finite() {
        return 0.0;
    }
    let mut gain = TARGET_LUFS - loudness_lufs;
    if gain > 0.0 {
        // A peak at or above the ceiling leaves no room for a boost.
        let headroom = if peak_dbfs.is_finite() {
            (PEAK_CEILING_DB - peak_dbfs).max(0.0)
        } else {
            0.0
        };
        gain = gain.min(headroom);
    }
    gain = gain.clamp(-MAX_CUT_DB, MAX_BOOST_DB);
    if !gain.is_finite() || gain.abs() < NEUTRAL_BELOW_DB {
        return 0.0;
    }
    (gain * 100.0).round() / 100.0
}

/// Decode `path` and measure its loudness and true peak.
///
/// The format is found from the file contents (MP3, FLAC, AAC/M4A, Ogg
/// Vorbis, WAV and PCM are built in). Any error means "skip this song".
pub fn measure_file(path: &Path) -> Result<Measurement, String> {
    let file = File::open(path).map_err(|e| format!("could not open the audio file: {e}"))?;
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, stream, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("not audio the app can read: {e}"))?;
    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| "the file has no audio track".to_string())?;
    let track_id = track.id;
    let codec_params = track.codec_params.clone();
    let mut decoder = symphonia::default::get_codecs()
        .make(&codec_params, &DecoderOptions::default())
        .map_err(|e| format!("unsupported audio format: {e}"))?;

    let mut meter: Option<EbuR128> = None;
    let mut channels: usize = 0;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut frames_total: u64 = 0;
    let mut rate: u32 = 0;
    let mut bad_packets: u32 = 0;

    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            // End of the file. Some containers also report ResetRequired at a
            // format change; the part read so far is still valid audio.
            Err(SymphoniaError::IoError(err)) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(SymphoniaError::ResetRequired) => break,
            Err(err) => return Err(format!("could not read the audio file: {err}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            // A damaged packet is skipped; too many of them means the file is unusable.
            Err(SymphoniaError::DecodeError(_)) => {
                bad_packets += 1;
                if bad_packets > 100 {
                    return Err("too many damaged audio packets".to_string());
                }
                continue;
            }
            Err(SymphoniaError::IoError(err)) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(SymphoniaError::ResetRequired) => break,
            Err(err) => return Err(format!("could not decode the audio: {err}")),
        };

        let spec = *decoded.spec();
        let frame_count = decoded.frames();
        if frame_count == 0 {
            continue;
        }
        let channel_count = spec.channels.count();
        if meter.is_none() {
            if channel_count == 0 {
                return Err("the audio has no channels".to_string());
            }
            channels = channel_count;
            rate = spec.rate;
            meter = Some(
                EbuR128::new(channels as u32, rate, Mode::I | Mode::TRUE_PEAK)
                    .map_err(|e| format!("could not start the loudness meter: {e}"))?,
            );
        }
        if channel_count != channels {
            // A mid-stream channel change is not expected for music files.
            continue;
        }

        let needed = frame_count * channels;
        let too_small = sample_buf.as_ref().map(|b| b.capacity() < needed).unwrap_or(true);
        if too_small {
            sample_buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        }
        let buf = sample_buf.as_mut().expect("sample buffer exists");
        buf.copy_interleaved_ref(decoded);
        let ebu = meter.as_mut().expect("meter exists");
        ebu.add_frames_f32(buf.samples())
            .map_err(|e| format!("could not measure the audio: {e}"))?;
        frames_total += frame_count as u64;
    }

    let Some(meter) = meter else {
        return Err("the file has no audio samples".to_string());
    };
    let loudness_lufs = meter
        .loudness_global()
        .map_err(|e| format!("could not read the loudness: {e}"))?;
    let mut peak_linear: f64 = 0.0;
    for channel in 0..channels as u32 {
        let peak = meter
            .true_peak(channel)
            .map_err(|e| format!("could not read the peak level: {e}"))?;
        peak_linear = peak_linear.max(peak);
    }
    let peak_dbfs = if peak_linear > 0.0 {
        20.0 * peak_linear.log10()
    } else {
        f64::NEG_INFINITY
    };
    let seconds = if rate > 0 {
        frames_total as f64 / rate as f64
    } else {
        0.0
    };
    Ok(Measurement {
        loudness_lufs,
        peak_dbfs,
        gain_db: normalized_gain_db(loudness_lufs, peak_dbfs),
        seconds,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::PI;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[test]
    fn gain_cuts_loud_songs_to_target() {
        // -10 LUFS is 6 dB above the -16 target; a cut never clips.
        assert_eq!(normalized_gain_db(-10.0, -1.0), -6.0);
        // A clipped master still only gets the target cut.
        assert_eq!(normalized_gain_db(-8.0, 2.0), -8.0);
    }

    #[test]
    fn gain_boosts_quiet_songs_within_peak_headroom() {
        // Needs +8 dB, peak at -6 dBFS leaves +5 dB under the -1 dBFS ceiling.
        assert_eq!(normalized_gain_db(-24.0, -6.0), 5.0);
        // Peak at -20 dBFS leaves plenty of room: the target boost applies.
        assert_eq!(normalized_gain_db(-20.0, -20.0), 4.0);
    }

    #[test]
    fn gain_leaves_no_room_when_peak_is_too_high() {
        // Quiet song with a peak above the ceiling: no boost, and no cut.
        assert_eq!(normalized_gain_db(-30.0, -0.1), 0.0);
        assert_eq!(normalized_gain_db(-30.0, 1.0), 0.0);
    }

    #[test]
    fn gain_ignores_silence_and_tiny_changes() {
        assert_eq!(normalized_gain_db(f64::NEG_INFINITY, -3.0), 0.0);
        assert_eq!(normalized_gain_db(f64::NAN, -3.0), 0.0);
        assert_eq!(normalized_gain_db(-16.1, -5.0), 0.0);
        assert_eq!(normalized_gain_db(-16.3, -5.0), 0.3);
        assert_eq!(normalized_gain_db(-120.0, -60.0), 24.0);
    }

    /// Write a 16-bit PCM WAV file with a 1 kHz sine on every channel.
    fn write_wav(path: &Path, rate: u32, channels: u16, seconds: f32, amplitude: f32) {
        let frames = (rate as f32 * seconds) as u32;
        let block_align = channels * 2;
        let data_len = frames * block_align as u32;
        let mut bytes = Vec::with_capacity(44 + data_len as usize);
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data_len).to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&channels.to_le_bytes());
        bytes.extend_from_slice(&rate.to_le_bytes());
        bytes.extend_from_slice(&(rate * block_align as u32).to_le_bytes());
        bytes.extend_from_slice(&block_align.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_len.to_le_bytes());
        for i in 0..frames {
            let t = i as f32 / rate as f32;
            let value = ((2.0 * PI * 1000.0 * t).sin() * amplitude * i16::MAX as f32) as i16;
            for _ in 0..channels {
                bytes.extend_from_slice(&value.to_le_bytes());
            }
        }
        std::fs::write(path, bytes).expect("write wav");
    }

    fn temp_wav(name: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        std::env::temp_dir().join(format!(
            "mstream-norm-test-{}-{}-{}.wav",
            std::process::id(),
            name,
            NEXT.fetch_add(1, Ordering::Relaxed)
        ))
    }

    #[test]
    fn measure_quiet_sine_gets_a_boost() {
        // Stereo 1 kHz sine at -20 dBFS peak in both channels. EBU R128 reads
        // it as -20 LUFS (the K-weighting curve adds +0.69 dB at 1 kHz), so
        // it needs a +4 dB boost.
        let path = temp_wav("quiet");
        write_wav(&path, 48_000, 2, 6.0, 0.1);
        let result = measure_file(&path);
        let _ = std::fs::remove_file(&path);
        let m = result.expect("measure quiet wav");
        assert!((m.loudness_lufs - (-20.0)).abs() < 0.4, "loudness {}", m.loudness_lufs);
        assert!((m.peak_dbfs - (-20.0)).abs() < 1.0, "peak {}", m.peak_dbfs);
        assert!((m.gain_db - 4.0).abs() < 0.5, "gain {}", m.gain_db);
        assert!((m.seconds - 6.0).abs() < 0.05, "seconds {}", m.seconds);
    }

    #[test]
    fn measure_loud_sine_gets_a_cut() {
        // Stereo 1 kHz sine at -0.45 dBFS peak reads as about -0.44 LUFS, so
        // it needs about -15.6 dB. A cut moves the peak down, so it cannot clip.
        let path = temp_wav("loud");
        write_wav(&path, 44_100, 2, 6.0, 0.95);
        let result = measure_file(&path);
        let _ = std::fs::remove_file(&path);
        let m = result.expect("measure loud wav");
        assert!((m.loudness_lufs - (-0.44)).abs() < 0.5, "loudness {}", m.loudness_lufs);
        assert!((m.gain_db - (-15.56)).abs() < 0.6, "gain {}", m.gain_db);
        assert!(m.gain_db < 0.0);
    }

    #[test]
    fn measure_rejects_non_audio() {
        let path = temp_wav("bad");
        std::fs::write(&path, b"this is not an audio file").expect("write junk");
        let result = measure_file(&path);
        let _ = std::fs::remove_file(&path);
        assert!(result.is_err());
    }
}
