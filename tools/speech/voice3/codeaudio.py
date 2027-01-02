"""Local evidence for a letter ending in /i/ followed by Mandarin yi.

An ASR can segment the same vowel as a letter E. Look for a sustained second
nucleus or pitch reset in the *current* recording. This weak cue is only used
for a single disputed slot with independent, contextual web confirmation.
No identifier, brand, speaker reference, or previous recording enters here.
"""
from functools import lru_cache

import numpy as np


# Mono 16 kHz PCM. Keep the analysis window narrow even for slow speech.
WIDTH = 640  # 40 ms
HOP = 100    # 6.25 ms
FFT = 1024


@lru_cache(maxsize=2)
def _window(width):
    window = np.hanning(width)
    # Compensate for the window's autocorrelation. Discount long lags to
    # avoid selecting a subharmonic when two correlation peaks nearly tie.
    ac = np.correlate(window, window, 'full')[width-1:width-1+212]
    return window, (ac[0]/ac)**.9, 1 - np.arange(40, 211)*.0007


def _track(signal, width=WIDTH, hop=HOP):
    window, gain, weight = _window(width)
    frames = np.lib.stride_tricks.sliding_window_view(signal, width)[::hop].astype(np.float32)
    frames -= frames.mean(axis=1, keepdims=True)
    frames *= window
    power = np.abs(np.fft.rfft(frames, n=FFT, axis=1))**2
    corr = np.fft.irfft(power, n=FFT, axis=1)[:, :212]
    level = np.maximum(corr[:, 0], 1.)
    corr *= gain
    corr /= level[:, None]
    peak = (corr[:, 1:-1] > corr[:, :-2]) & (corr[:, 1:-1] >= corr[:, 2:])
    peaks = np.where(peak, corr[:, 1:-1], -2)[:, 39:210]
    lag = (peaks*weight).argmax(axis=1) + 40
    rows = np.arange(len(level))
    a, b, c = (corr[rows, lag+i] for i in (-1, 0, 1))
    # Interpolate the pitch peak so a small rate change need not cross an
    # integer period boundary. Ignore rows with no local maximum.
    delta = np.clip(.5*(a-c)/(a-2*b+c-1e-9), -.5, .5)
    pitch = 16000 / (lag+delta)

    def band(low, high):
        i, j = (round(hz*FFT/16000) for hz in (low, high))
        fraction = power[:, i:j].sum(axis=1) / ((FFT//2)*level)
        return 10*np.log10(np.maximum(1e-10, fraction))

    # A close front vowel has little energy between its first two formants.
    # A flat tone, low vowel, hiss, or impulse alone cannot supply evidence.
    energy = 10*np.log10(level)
    voiced = ((energy > energy.max()-26) & (b > .66) & peak[rows, lag-1]
              & (pitch > 80) & (pitch < 375))
    mid, high = band(600, 2000), band(2100, 5000)
    vowel = voiced & (mid < -16) & (high > -32)
    # Spectral tilt varies across voices and microphones. Keep quieter
    # neighbouring frames to recover the edges of a fragmented vowel.
    nearby = voiced & (mid < -14) & (high > -35)
    return vowel, pitch, energy, nearby


def _spelled_pair(notes, level, length):
    # Two separately stressed letters. Energy recovers after a trough
    # with a fresh pitch onset, then falls again at the release.
    # Automatic gain control can flatten the valley between attacks.
    # A steep initial fall with a small recovery and a second release
    # still contradicts a held high vowel.
    if (length > .68 and np.ptp(level) < 6 and notes[2]-notes[7] > 3
            and .35 < notes[13]-min(notes[6:10]) < 1.5 and 1 < notes[14]-notes[17] < 3.5
            and notes[2]-notes[16] > 3.2):
        return True
    floor = min(level[3:8])
    if (length > .72 and np.ptp(level) < 4 and notes[2]-notes[7] > 2.3 and notes[13]-min(notes[6:10]) > .4
            and notes[14]-notes[17] > .65 and min(max(level[:3]), max(level[-3:]))-floor > 1.25):
        return True
    # A short single vowel can end with a small regular fall. With no
    # separate attack in level or pitch there is no basis to insert yi.
    return (length < .85 and np.ptp(level) < 2.1 and 1.25 < notes[2]-notes[16] < 2.9
            and notes[2]-notes[14] < 1.9 and level[-1] > level[0]+.3
            and np.max(np.diff(notes[2:17])) < .08)


def _contour(pitch, energy, voiced, length, *, terminal=False):
    # Compare semitone *changes* within one voiced stretch, in relative
    # time. The speaker's absolute pitch and speaking speed are not votes.
    samples = np.linspace(0, len(pitch)-1, 19)
    good = np.flatnonzero(voiced)
    notes = 12*np.log2(np.interp(samples, good, pitch[good]))
    level = np.interp(samples[4:15], np.arange(len(pitch)), energy)
    if terminal and _spelled_pair(notes, level, length):
        return -1
    onset, early, first, middle, second, tail = (
        np.median(notes[i-1:i+2]) for i in (2, 4, 7, 10, 14, 16))
    # A pair of independently stressed letters can bridge a short tracking
    # hole. A deep valley followed by a pitch restart is a veto even if a
    # truncated prefix on its own sounds numeric.
    trough = level[3:8].min()
    if (length > 1.2 and first-middle > 1 and second-middle > 2
            and level[:3].max()-trough > 7 and level[-3:].max()-trough > 4):
        return -1
    # In a long, divided vowel a deep dip in energy combined with a
    # pitch change can be mistaken for the start of a second tone.
    # Treat the independently stressed vowels as letters.
    if (length > 1.15 and np.ptp(notes[4:15]) > 3
            and min(level[:3].max(), level[-3:].max())-trough > 6):
        return -1
    # One syllable held at a steady pitch and volume, with a fall only
    # at release, is also how a single letter can sound. Do not count its
    # release as a second nucleus, even in the wider spectral band.
    spread = np.ptp(level[:9])
    even = spread < 1.5 or (abs(middle-onset) < .4 and spread < 2.5)
    if length < 1 and even and np.ptp(notes[4:13]) < .5 and notes[12]-tail > .5:
        return -1
    jump = np.max(np.abs(np.diff(notes[2:17])))
    if (jump > 2.6 or np.ptp(level) > 12
            or abs(tail-second) > 2 or np.ptp(notes[2:17]) < .5):
        return 0  # unstable tracking, a gap, or no measurable inflection
    rise = middle-first
    late = second-middle
    span = second-first
    # In a short final pair, an uninterrupted fall with a fresh burst
    # of energy at its end may be a single letter followed by the next
    # consonant. Do not insert a digit into that transition.
    if (terminal and length <= 1 and notes[6]-notes[16] > 2.5
            and notes[13]-notes[16] > .8 and np.max(np.diff(notes[6:17])) < .15):
        release = np.interp(samples[17], np.arange(len(energy)), energy)
        if release-level[-4:].min() >= 3:
            return -1
    # Phrase-final lowering can mask the level second vowel. Require a
    # steady onset followed by a distinct change in slope (a delayed fall
    # or a level ending), or a clear pitch turn. This is a weak cue only
    # when the entire vowel is centered and continuously tracked.
    if (terminal and length <= 1.35 and jump <= 1.9 and np.ptp(level) <= 9
            and abs(tail-second) < 1.5):
        steady = abs(early-onset) < .5 and np.ptp(notes[1:6]) < 1
        drop = onset-second
        delayed = drop > 2.5 and onset-first < .31*drop and late < -.8 and rise < -.45
        level_end = rise < -1 and late >= -.65 and abs(tail-middle) < .8 and tail-second < .35
        turn = (early-onset < -.45 and rise > .15 and late > .45
                and tail-middle > .45 and span > 1.35)
        if (steady and (delayed or level_end)) or turn:
            return 1
    if terminal and .8 < length < 1.45 and jump < 2.4 and np.ptp(level) < 8:
        # At a phrase boundary, look for a rebound or a plateau after
        # the fall. A continuous glide, or a pause, cannot establish it.
        together = min(level[:3].max(), level[-3:].max())-trough < 3
        slow_start = abs(early-onset) < 1 and np.ptp(notes[1:5]) < 1
        late_fall = (rise < -.8 and late < -.85 and first < onset-.7
                     and onset-first < .38*(onset-second) and .15 < tail-second < 1.6)
        plateau = (first < onset-1.5 and rise < -.4 and late > -.9
                   and abs(tail-second) < 1.25 and tail-first > -2.7
                   and -1 <= tail-middle < 1.6)
        if together and ((slow_start and late_fall) or plateau):
            return 1
    if span < -2.35 and late < -1.25 and rise < -.5:
        return -1  # uninterrupted falling glide, insufficient to infer yi
    # A level second nucleus may end with a small fall. A brief fragment
    # of a continuously falling vowel can mimic this, so require more of
    # that nucleus when there is little room between the two sounds.
    held = (-1.3 <= rise <= .85 and -1.55 <= late <= 1.2
            and span >= -2.1 and tail-middle >= -2.1)
    recovery = (-1.5 <= rise <= 0 and -1.4 <= late <= 0
                and tail-middle > -1.25 and tail >= second)
    reset = (1 <= rise <= 3.6 and .45 <= late <= 2.5
             and tail-middle >= .5 and early-onset < -.4)
    if length < .93 and span < -1.35 and (early-onset < -.5 or tail-onset < -3):
        return 0
    return int(held or reset or recovery)


def _bounds(pcm):
    if not 16000 <= len(pcm) <= 7*32000 or len(pcm) % 2:
        return None
    signal = np.frombuffer(pcm, '<i2')
    frames = signal[:len(signal)//160*160].reshape(-1, 160).astype(np.float32)
    level = frames.std(axis=1)
    noise, voiced = np.percentile(level, [10, 90])
    active = np.flatnonzero(level > max(32, voiced*.05, min(voiced*.23, noise*1.8)))
    if not active.size:
        return None
    return int(active[0])*160, int(active[-1]+1)*160


def _stressed_release(pitch, energy, group):
    """Reject a single /i/ with a separate attack and stressed release.

    The onset of an independently pronounced vowel may gain in power
    before its pitch falls. A level syllable, a sustained falling tone,
    or a tracking discontinuity does not by itself give this veto.
    """
    i, j = group[0], group[-1]+1
    if len(group) < 12 or len(group) < .8*(j-i):
        return False
    # Relative semitones and dB, independent of the speaker and gain.
    samples = np.linspace(i, j-1, 19)
    notes = 12*np.log2(np.interp(samples, group, pitch[group]))
    if np.max(np.abs(np.diff(notes[3:16]))) >= 1.5 or np.ptp(notes[2:9]) >= 1.5:
        return False
    middle, late, tail = (np.median(notes[n-1:n+2]) for n in (9, 12, 16))
    # At least half the fall must be concentrated in the release.
    fall = middle-tail
    if fall <= 2.4 or late-tail <= .5*fall:
        return False
    level = np.interp(samples, np.arange(i, j), energy[i:j])
    return bool(level[5:13].max()-np.median(level[2:5]) > 1.5)


def separate_letter(pcm, position, symbols):
    """Veto a separate, stressed E when time-warped reads both prefer 1.

    A distinct break before the letter or a separately stressed /i/
    can rule out the numeric reading. Absence of these features never
    supplies a digit.
    """
    bounds = _bounds(pcm)
    if not bounds or not 0 < position < symbols:
        return False
    lo, hi = bounds
    unit = (hi-lo)/symbols
    if not 1500 <= unit <= 9600:
        return False
    center = lo+(position+.5)*unit
    start = max(0, int((center-2*unit)//HOP)*HOP)
    signal = np.frombuffer(pcm, '<i2')
    vowel, pitch, energy, _ = _track(signal[start:int(center+1.6*unit)])
    active = np.flatnonzero(vowel)
    quiet = energy < energy.max()-30
    width = max(3, int(.07*unit/HOP))
    for group in np.split(active, np.flatnonzero(np.diff(active) > 4)+1):
        if len(group) < 7 or len(group)*HOP < .35*unit:
            continue
        i, j = group[0], group[-1]+1
        shift = abs(start+WIDTH/2+(i+j)*HOP/2-center)/unit
        if shift > .85:
            continue
        # A prolonged break can delay a separate letter past the nominal
        # center. Only use a short break or stress near the expected slot.
        interval = width if shift <= .6 else max(width, int(.17*unit/HOP)+1)
        segment = quiet[max(0, i-int(.4*unit/HOP)):i]
        if len(segment) >= interval and np.any(
                np.lib.stride_tricks.sliding_window_view(segment, interval).all(axis=1)):
            return True
        if shift <= .6 and _stressed_release(pitch, energy, group):
            return True
    return False


def label_views(pcm, context):
    """Two full-speed reads with different margins around a short label."""
    bounds = _bounds(pcm)
    if not bounds or bounds[1]-bounds[0] < 3840:
        return ()
    start, end = bounds
    clip = bytes(pcm[2*max(0, start-160):2*(end+320)])
    pad = bytes(3200)
    return pad+clip, (pad+clip+pad if context else clip)


def initials_views(pcm, preceding):
    """Recheck a possible romanized series only if the code has a blended /i/."""
    if blended_vowel(pcm, preceding, 0) != 1:
        return ()
    start, end = _bounds(pcm)
    clip = bytes(pcm[2*max(0, start-480):2*(end+1120)])
    # Keep all speech at its original rate, with 80 ms before vs. 150 ms
    # after. Advancing the start changes the decoder's frame alignment.
    return bytes(2560)+clip+bytes(1280), clip+bytes(4800)


def revision_views(pcm, symbols):
    """Two local reads for a model with a *second*, numbered revision.

    Only vary the silence around a very fast label. Do not compress it
    further. Keep a margin around speech and require the decoder to hear
    the entire designation and both sides of the sentence in both reads.
    """
    from audio18 import views
    bounds = _bounds(pcm)
    if not bounds or bounds[1]-bounds[0] < 3840:
        return tuple(views(pcm))[1:]
    start, end = bounds
    clip = bytes(pcm[2*max(0, start-160):2*(end+320)])
    if end-start < symbols*2400:
        return clip, b'\0'*3200+clip+b'\0'*3200
    original, slow, fast = views(clip)
    if end-start > symbols*4480:
        return b'\0'*3200+original+b'\0'*3200, slow
    return slow, fast


def blended_vowel(pcm, before, after):
    """Return 1 for support, -1 for contrary evidence, 0 to defer to ASR.

    before and after count the context either side of a three-symbol code.
    The estimated position only bounds the search. Find the actual vowel
    boundaries using voicing and the spectrum instead of cutting by length.
    """
    bounds = _bounds(pcm)
    if not bounds or before < 1 or after < 0:
        return 0
    lo, hi = bounds
    signal = np.frombuffer(pcm, '<i2')
    unit = (hi-lo)/(before+3+after)
    if not 1500 <= unit <= 9600:
        return 0
    center = lo+(before+1)*unit
    start = max(0, int(center-2.8*unit))
    end = min(len(signal), int(center+2.8*unit))
    limit = min(1.95, .72+.09*(before+after))

    falls = []

    def measure(width, hop):
        vowel, pitch, energy, nearby = _track(signal[start:end], width, hop)
        offset = start+width/2-center
        primary = _nucleus(vowel, pitch, energy, unit, offset, limit, vowel,
                           hop=hop, final=not after, falls=falls, nearby=nearby)
        if primary or np.array_equal(vowel, nearby):
            return primary, False
        # A negative in the less selective band cannot, on its own, veto
        # ASR. It still rules out trying another frame to obtain a digit.
        wide = _nucleus(nearby, pitch, energy, unit, offset, limit, vowel, hop=hop)
        return max(0, wide), wide < 0

    result, conflict = measure(WIDTH, HOP)
    if result < 0 and falls:
        # A delayed fall with a flat release is also possible when a
        # digit and a letter run together. Even on agreement, defer to
        # the two ASR reads. Never use this weaker shape as a vote.
        measure(480, 80)
        return 0 if len(falls) == 2 and abs(falls[0]-falls[1]) < .10 else -1
    if result or conflict:
        return result
    # When the longer frame straddles a consonant, re-evaluate the same
    # speech at 30 ms / 5 ms. This is not an extra ASR or search request.
    second, conflict = measure(480, 80)
    if second or conflict or len(falls) != 2:
        return max(0, second)
    # Both independent window sizes must see a fall that levels out
    # at the same position. A lone measurement never supplies a digit.
    return int(abs(falls[0] - falls[1]) < .10)


def _settled(notes, length):
    if not .78 <= length <= 1.25:
        return False
    # Look for a continuously voiced descent that settles before release,
    # rather than counting the last falling frames as another syllable.
    start = np.median(notes[1:4])
    bottom = np.median(notes[11:14])
    shoulder = np.median(notes[14:17])
    return (np.ptp(notes[1:4]) < 1.3 and notes[4] - notes[10] > 1.5
            and np.max(np.diff(notes[3:12])) < .5
            and np.max(np.abs(np.diff(notes[2:16]))) < 2.5
            and start-bottom > 3 and -.35 < shoulder-bottom < 2.5)


def _rebound(notes):
    # Require a second pitch movement over multiple samples. A lone
    # unstable frame at the release of a letter does not count.
    low = np.argmin(notes[5:15])+5
    lift = np.diff(notes[low:18])
    return (notes[2]-notes[low] > 1 and notes[17]-notes[low] > 1
            and np.max(np.abs(np.diff(notes[2:18]))) < 2.6
            and np.min(lift) > -.6 and notes[16]-notes[low] > .4
            and np.max(lift) < .85*(notes[17]-notes[low]))


def _delayed(notes):
    # Check that a steep fall starts after a level onset and comes to a
    # stop before the very last frames. A sustained glide fails this test.
    drop = notes[2]-notes[15]
    return (drop > 3.5 and np.ptp(notes[1:4]) < .7 and notes[2]-notes[5] < drop/3
            and notes[4]-notes[11] > 2 and np.max(np.diff(notes[3:12])) < .6
            and np.max(np.abs(np.diff(notes[2:16]))) < 2.5
            and np.ptp(notes[14:17]) < .7 and notes[17] > np.max(notes[14:17])+.2)


def _nucleus(vowel, pitch, energy, unit, offset, limit, core, *, hop, final=False, falls=None, nearby=None):
    at = np.flatnonzero(vowel)
    groups = []
    # Bridge tracking holes of at most three hops. A second sizeable /i/
    # separated by a pause is also consistent with two spelled letters.
    for group in np.split(at, np.flatnonzero(np.diff(at) > 4)+1):
        if len(group) < 7:
            continue
        i, j = group[0], group[-1]+1
        length = (j-i)*hop/unit
        shift = abs(offset+(i+j)*hop/2)/unit
        if shift < 2.1:
            groups.append((length-.25*shift, i, j, length, shift, len(group)))
    if not groups:
        return 0
    (_, i, j, length, shift, count), *others = sorted(groups, reverse=True)
    for _, left, right, width, distance, _ in others:
        gap = min(abs(i-right), abs(j-left))*hop/unit
        if width > .37 and gap < .65:
            return -1
        # A second, shorter /i/ may be isolated by a real pause. Require
        # both vowels to be inside the disputed pair, not in the context.
        if max(shift, distance) < 1 and length+width > 1:
            if gap < .85 and min(length, width) > .6:
                return -1
            if (gap < .55 and length > .45 and width > .28
                    and np.ptp(energy[left:right]) < 10):
                return -1
    if (shift > limit or not .72 <= length <= 1.8 or j-i < 17 or count < .8*(j-i)
            or not i or j == len(vowel) or np.count_nonzero(core[i:j]) < .4*(j-i)):
        return 0
    # A long vowel well after the expected transition can belong to
    # the following letter. Look for a short but clearly voiced /i/ at
    # the transition itself, including groups too short to be the main
    # vowel. A weak fragment or a quiet gap is not enough to veto.
    if final and offset+(i+j)*hop/2 > .5*unit:
        prior = at[at < i]
        if len(prior) >= 4:
            earlier = np.split(prior, np.flatnonzero(np.diff(prior) > 4)+1)[-1]
            begin, end = earlier[0], earlier[-1]+1
            if (len(earlier) >= 4 and .10*unit <= (end-begin)*hop <= .30*unit
                    and abs(offset+end*hop) < .25*unit and .10*unit < (i-end)*hop < .55*unit
                    and energy[begin:end].max() >= energy[i:j].max()-6
                    and energy[end-1:i+1].min() >= energy[begin:end].max()-8):
                return -1
    terminal = final and shift < .4 and count > .88*(j-i)
    result = _contour(pitch[i:j], energy[i:j], vowel[i:j], length, terminal=terminal)
    if (result > 0 or not terminal or falls is None or count < .92*(j-i)
            or not .78 <= length <= 1.25 or np.ptp(energy[i+2:j-2]) > 14):
        return result
    # A second /i/ can be faint near the end of a spelled sequence.
    # Reject even a short neighbouring vowel in the looser spectral band.
    at = np.flatnonzero(nearby)
    for group in np.split(at, np.flatnonzero(np.diff(at) > 4)+1):
        if not len(group) or (group[0] < j and group[-1] >= i):
            continue
        middle = offset + (group[0]+group[-1]+1)*hop/2
        if abs(middle) < unit and (group[-1]+1-group[0])*hop > .20*unit:
            return result
    notes = 12*np.log2(np.interp(np.linspace(i, j-1, 19), at, pitch[at]))
    # Only a previously ambiguous vowel may supply a positive vote.
    # A strong falling tone can at most trigger a local ASR replay.
    if result < 0:
        matched = _delayed(notes)
    else:
        matched = _settled(notes, length) or _rebound(notes)
    if matched:
        falls.append((offset+(i+j)*hop/2)/unit)
    return result


def glide_views(pcm, preceding):
    """Find a close-to-open vowel glide in a three-symbol final label.

    This is a gate for *local* prefix reads, never a vote. L and O are
    both common letters, so require sustained energy on either side of
    a rapid change in spectrum. An isolated vowel or pause is insufficient.
    """
    bounds = _bounds(pcm)
    if not bounds or preceding < 1:
        return ()
    lo, hi = bounds
    unit = (hi-lo)/(preceding+3)
    if not 1500 <= unit <= 9600:
        return ()
    center = lo+(preceding+1.5)*unit
    start = max(0, int(center-1.65*unit))
    x = np.frombuffer(pcm, '<i2')[start:int(center+1.6*unit)]
    width, hop = 480, 80
    frames = np.lib.stride_tricks.sliding_window_view(x, width)[::hop].astype(np.float32)
    frames -= frames.mean(axis=1, keepdims=True)
    frames *= _window(width)[0]
    power = np.abs(np.fft.rfft(frames, n=512, axis=1))**2
    total = np.maximum(power.sum(axis=1), 1.)

    def band(low, high):
        i, j = (round(hz*512/16000) for hz in (low, high))
        return power[:, i:j].sum(axis=1)/total

    time = (start+np.arange(len(frames))*hop+width/2-center)/unit
    active = total > total.max()*.02
    narrow = (active & (time > -1.2) & (time < .05) &
              (band(600, 2000) < .032) & (band(2100, 4700) > .00032))
    # Do not bridge the two sounds with broadband background noise.
    opened = active & (band(650, 1200) > .08) & (band(2200, 7600) < .25)
    at = np.flatnonzero(narrow)
    for group in np.split(at, np.flatnonzero(np.diff(at)>3)+1):
        if len(group)*hop < .3*unit:
            continue
        end = time[group[-1]]
        if end < -.7:
            continue
        following = time[opened & (time > end) & (time < end+1.35)]
        if (len(following)*hop < .4*unit or following[0]-end > .18
                or np.count_nonzero(following > .25)*hop < .1*unit):
            continue
        # Stop at the expected end of the digit, then include a small
        # fraction of the final consonant. Never pad, warp or add a hint.
        cut = int(center+.5*unit)
        if cut >= 3840:
            return pcm[:2*cut], pcm[:2*(cut+int(.2*unit))]
    return ()


def _ending(signal, center, unit, width):
    """Locate one continuous close vowel in the two disputed syllables."""
    hop = 80  # 5 ms
    start = max(0, int(center-1.85*unit))
    start -= start % hop
    end = min(len(signal), int(center+1.75*unit))
    vowel, pitch, energy, _ = _track(signal[start:end], width, hop)
    at = np.flatnonzero(vowel)
    groups = []
    for group in np.split(at, np.flatnonzero(np.diff(at) > 4)+1):
        if len(group) < 6:
            continue
        i, j = group[0], group[-1]+1
        shift = (start+width/2+(i+j)*hop/2-center)/unit
        length = (j-i)*hop/unit
        if abs(shift) < 1.12:
            groups.append((length-.3*abs(shift), i, j, shift, length, len(group)))
    if not groups:
        return None
    (_, i, j, shift, length, voiced), *others = sorted(groups, reverse=True)
    if (voiced < .93*(j-i) or (j-i)*hop < 1760 or not i or j+10 > len(energy)
            or any(g[4] > .20 and abs(g[3]) < .75 for g in others) or abs(shift) > .65):
        return None
    grid = np.linspace(i, j-1, 19)
    notes = 12*np.log2(np.interp(grid, at, pitch[at]))
    notes -= np.median(notes[14:17])
    level = np.interp(grid, np.arange(len(energy)), energy)
    level -= np.max(level[1:-1])
    left, right = int(start+i*hop+width/2), int(start+j*hop+width/2)
    clear = not any(g[4] > .20 for g in others)
    if _spelled_pair(notes, level[4:15], length):
        if not clear:
            return None
        # A weak release can rule out a digit without establishing that
        # a separate letter was spoken. Never expand an isolated vowel.
        flowing = (length >= .5 and right-left >= 2080
                   and np.min(energy[j:j+12]) >= np.max(energy[i:j])-6)
        return ('letter' if flowing else 'separate'), left, right
    # A long vowel alone only proposes two ASR prefix cuts. The normal
    # separate-letter veto and a fresh search consensus are still required.
    late = (1 <= length <= 1.65 and abs(shift) <= .55 and right-left >= 3200
            and np.ptp(notes[2:16]) >= 2 and np.ptp(level[2:16]) <= 6)
    if not clear or not -.6 <= shift <= .33:
        return ('held', left, right) if late else None
    rise = np.median(level[-4:-1])-np.median(level[4:9])
    # Long, voiced dip and recovery. Confirm at both cut points with ASR.
    if 1 <= length <= 1.75 and right-left >= 3200:
        low = np.min(notes[5:12])
        if (low < -1.5 and max(notes[:4]) > 2.5 and notes[4]-low > 2.2
                and np.ptp(notes[12:17]) < 1.4 and np.ptp(level[10:17]) < 8
                and rise > -6 and np.ptp(level[2:-1]) < 11):
            return 'dip', left, right
    # Short coarticulation. Require both a pitch plateau and a renewed
    # attack continuing into the next sound, without a pause.
    if (.42 <= length < .72 and np.ptp(level[3:16]) <= 4.5
            and np.ptp(notes[3:17]) <= 2 and .65 < notes[1]-notes[13] < 4
            and .55 < rise < 3.5 and np.ptp(notes[9:17]) <= .8
            and np.max(np.diff(notes[3:17])) <= .35
            and np.min(energy[j:j+12]) >= np.max(energy[i:j])-6):
        return 'short', left, right
    return ('held', left, right) if late else None


def _activity(pcm):
    x = np.frombuffer(pcm, '<i2')
    frames = x[:len(x)//160*160].reshape(-1, 160).astype(np.float32)
    levels = frames.std(axis=1)
    at = np.flatnonzero(levels > max(32, np.percentile(levels, 90)*.12))
    runs = [g for g in np.split(at, np.flatnonzero(np.diff(at) > 5)+1) if len(g) >= 8]
    if runs:
        return int(runs[0][0])*160, int(runs[-1][-1]+1)*160
    return 0, len(x)


def isolate(pcm, bounds, *, long_lead=False):
    """Use the same 150/100 ms margins for local replay at different VAD cuts."""
    _, left, right = bounds
    lo, hi = _activity(pcm)
    if long_lead and lo <= 9600:
        return pcm, left, right
    start, end = lo-2400, hi+1600
    if start > left-WIDTH or end < right+WIDTH:
        return pcm, left, right
    clip = pcm[max(0, 2*start):2*end]
    return (bytes(max(0, -2*start))+clip+bytes(max(0, 2*end-len(pcm))),
            left-start, right-start)


def ending(pcm, before):
    """Return aligned boundaries only if two window sizes independently agree."""
    bounds = _bounds(pcm)
    if not bounds or not 1 <= before <= 8:
        return None
    lo, hi = bounds
    # Suppress distant clicks without shifting the vowel frames.
    first, last = _activity(pcm)
    if first-lo > 4800:
        lo = first
    if hi-last > 4800:
        hi = last
    unit = (hi-lo)/(before+3)
    if not 1400 <= unit <= 9700:
        return None
    center = lo+(before+1)*unit
    signal = np.frombuffer(pcm, '<i2')
    a = _ending(signal, center, unit, WIDTH)
    if not a:
        return None
    b = _ending(signal, center, unit, 480)
    tolerance = 400 if a[0] == 'held' else 240
    if b and a[0] == b[0] and max(abs(a[1]-b[1]), abs(a[2]-b[2])) < tolerance:
        return a
    return None


def repeat_clips(pcm, count):
    """Split short isolated labels on long acoustic gaps. Reject extra speech."""
    if not 2 <= count <= 4 or not 32000 <= len(pcm) <= 16*32000 or len(pcm) % 2:
        return ()
    x = np.frombuffer(pcm, '<i2')
    levels = x[:len(x)//160*160].reshape(-1, 160).astype(np.float32).std(axis=1)
    active = np.flatnonzero(levels > max(32, .35*np.percentile(levels, 90)))
    # A brief click between silences must not link two otherwise separate
    # phrases. Keep the original samples for all subsequent verification.
    islands = np.split(active, np.flatnonzero(np.diff(active) > 20)+1)
    runs = [g for g in islands if len(g) >= 8]
    if not runs:
        return ()
    active = np.concatenate(runs)
    gaps = np.diff(active)
    cuts = np.sort(np.argsort(gaps)[-(count-1):])
    if len(cuts) != count-1 or np.min(gaps[cuts]) < 41:
        return ()
    groups = np.split(active, cuts+1)
    if any(len(g) < 11 or g[-1]-g[0] < 50 for g in groups):
        return ()
    return tuple(pcm[max(0, g[0]-30)*320:(g[-1]+10)*320] for g in groups)


def slow_vowel(pcm, left, right, factor):
    """Local WSOLA for a short voiced interval. No prompt or inserted sound.

    Only re-read a completely bounded nucleus. Retain the attack, the
    release and all surrounding speech. Return audio for ASR only.
    """
    size, hop = 640, 160
    if not (size <= left < right <= len(pcm)//2-size and 1760 <= right-left <= 8000
            and 1 < factor <= 2.25):
        return b''
    x = np.frombuffer(pcm, '<i2').astype(float)
    start, end = left-size//2, right+size//2
    source = x[start:end]
    span = round((len(source)-size)*factor)
    out = np.zeros(span+size)
    weights = np.zeros(len(out))
    mask = np.hanning(size)
    # Adjacent alignment windows share all but one sample. Compute their
    # norms once. The bounded sum of squared int16 values is exact in
    # float64, so the candidate scores and overlap positions stay intact.
    overlap = size-hop
    squares = np.concatenate(([0.], np.cumsum(source*source)))
    norms = np.sqrt(squares[overlap:]-squares[:-overlap]+.1)
    windows = np.lib.stride_tricks.sliding_window_view(source, overlap)
    out[:size] = source[:size]*mask
    weights[:size] = mask
    for dest in range(hop, span, hop):
        lo = max(0, int(dest/factor)-155)
        hi = min(len(source)-size, int(dest/factor)+155)
        if hi <= lo:
            continue
        ref = out[dest:dest+size-hop]
        score = (windows[lo:hi]@ref)/norms[lo:hi]
        i = lo+np.argmax(score)
        weights[dest:dest+size] += mask
        out[dest:dest+size] += source[i:i+size]*mask
    out[-size:] += source[-size:]*mask
    weights[-size:] += mask
    out /= np.maximum(.00001, weights)
    out[:hop], out[-hop:] = source[:hop], source[-hop:]
    return np.rint(np.concatenate([x[:start], out, x[end:]])).clip(-32768, 32767).astype('<i2').tobytes()
