"""Generated PCM and fake search replies. No GPU, user audio, or Internet."""
from pathlib import Path
import sys
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

HERE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(HERE), str(HERE.parent/'polish'/'v18')]
import codeaudio
import modelcodes
from notation import surface
from termsearch import TermLookup
from voice import Voice


LEVEL = (216, 211, 200, 194, 196, 199, 194, 193, 191, 190)
RESET = (220, 209, 190, 170, 190, 210, 218, 220)
FALL = (289, 265, 244, 227, 209, 195, 175, 165, 155)


def phrase(notes, rate=1., silence=0):
    # Two syllables before a three-symbol code. Simulate a close front
    # vowel with a high second formant, bounded by unvoiced consonants.
    unit = int(3600/rate)
    x = np.random.default_rng(21).normal(0, 1100, 5*unit)
    y = np.linspace(0., 1., round(unit*1.25))
    pitch = np.interp(y, np.linspace(0., 1., len(notes)), notes)
    phase = 2*np.pi*np.cumsum(pitch)/16000
    start = round(unit*2.37)
    x[start:start+len(phase)] = 5800*np.sin(phase)+1900*np.sin(phase*14)
    return np.pad(x.astype('<i2'), round(silence*16)).tobytes()


class Timing(unittest.TestCase):
    def test_relative_pitch_and_speed(self):
        for rate in (.75, 1., 1.26, 1.5):
            for notes, vote in ((LEVEL, 1), (RESET, 1), (FALL, -1), ((220,)*7, 0)):
                with self.subTest(rate=rate, notes=notes):
                    pcm = bytearray(phrase(notes, rate, silence=117))
                    original = bytes(pcm)
                    self.assertEqual(codeaudio.blended_vowel(pcm, 2, 0), vote)
                    self.assertEqual(original, pcm)

    def test_missing_and_unreliable_signal(self):
        pcm = phrase(LEVEL)
        sine = (5000*np.sin(np.arange(32000)*.08)).astype('<i2').tobytes()
        for data in (b'', b'\0'*32000, pcm[:-1], pcm[:12000], pcm*10, sine,
                     phrase((230, 210, 180, 150, 250, 220, 245, 185))):
            self.assertEqual(codeaudio.blended_vowel(data, 2, 0), 0)
        self.assertEqual(codeaudio.blended_vowel(pcm, 0, 0), 0)
        self.assertEqual(codeaudio.blended_vowel(pcm, 2, -1), 0)
        self.assertEqual(codeaudio.blended_vowel(pcm, 200, 0), 0)

    def test_a_stressed_separate_letter_vetoes_the_two_numeric_reads(self):
        samples = np.frombuffer(phrase(LEVEL), '<i2').copy()
        # A marked stop before the stressed vowel. Keep the rest unchanged.
        samples[6100:8500] = 0
        audio = samples.tobytes()
        self.assertTrue(codeaudio.separate_letter(audio, 2, 5))
        self.assertFalse(codeaudio.separate_letter(audio, 4, 5))
        self.assertFalse(codeaudio.separate_letter(b'', 2, 5))
        self.assertFalse(codeaudio.separate_letter(audio, 2, 2))
        for text, replay in (('苹果 M E 芯片。', '苹果M1芯片。'),
                             ('英伟达 H E 零零显卡。', '英伟达H100显卡。')):
            item = modelcodes.suspect(text)
            with patch.object(codeaudio, 'separate_letter', return_value=True):
                self.assertEqual(modelcodes.acoustic(item, text, audio, lambda _: replay), 0)
            with patch.object(codeaudio, 'separate_letter', return_value=False):
                self.assertEqual(modelcodes.acoustic(item, text, audio, lambda _: replay), 2)

    def test_a_pause_in_the_previous_syllable_is_not_a_separate_letter(self):
        for at, expected in ((5600, False), (6500, True)):
            samples = np.frombuffer(phrase(LEVEL), '<i2').copy()
            samples[at:at+1480] = 0
            self.assertEqual(codeaudio.separate_letter(samples.tobytes(), 2, 5), expected)

    def test_terminal_pitch_lowering_requires_a_level_onset_and_clear_change(self):
        steps = np.arange(19)
        delayed = np.interp(steps, [0, 4, 7, 10, 14, 18], [0, .12, -.4, -1.65, -4.8, -5.7])
        def check(notes, final):
            return codeaudio._contour(200*np.exp2(notes/12), 88-np.linspace(0, 4, 19),
                                      np.ones(19, dtype=bool), 1., terminal=final)
        self.assertEqual(check(delayed, True), 1)
        self.assertEqual(check(delayed, False), -1)
        self.assertEqual(check(np.linspace(0, -9, 19), True), -1)
        self.assertEqual(check(np.zeros(19), True), 0)

    def test_divided_vowel_overrules_a_misleading_prefix(self):
        x = np.arange(19)
        notes = np.interp(x, [0, 7, 10, 14, 18], [0, -3, -5, -2, -2])
        energy = np.interp(x, [0, 6, 9, 12, 18], [96, 95, 84, 93, 90])
        self.assertEqual(codeaudio._contour(
            215*np.exp2(notes/12), energy, np.ones(19, dtype=bool), 1.5), -1)
        source = '澎湃 B E X。'
        with patch.object(codeaudio, 'blended_vowel', return_value=-1):
            self.assertEqual(modelcodes.acoustic(modelcodes.suspect(source), source,
                                                 phrase(RESET), lambda _: self.fail('replay')), 0)

    def test_release_alone_is_not_a_second_vowel(self):
        x = np.arange(19)
        voiced = np.ones(19, dtype=bool)
        for frequency in (130, 175, 250, 310):
            for released in (1, 1.5, 2):
                notes = np.interp(x, [0, 4, 12, 16, 18], [.3, .1, 0, -released, -released])
                pitch = frequency*np.exp2(notes/12)
                for level in (np.full(19, 92.), 92+.5*np.sin(x)):
                    self.assertEqual(codeaudio._contour(pitch, level, voiced, .86), -1)

    def test_a_quiet_release_cannot_create_a_digit_in_noise(self):
        frames = np.arange(19)
        notes = np.interp(frames, [0, 5, 11, 15, 18], [.3, -.1, -.2, -.9, -1.8])
        energy = 90+np.sin(frames)
        self.assertEqual(codeaudio._contour(
            180*np.exp2(notes/12), energy, np.ones(19, dtype=bool), .9, terminal=True), -1)

    def test_emphasis_on_each_side_of_a_quiet_interval(self):
        frames = np.arange(19)
        notes = np.interp(frames, [0, 7, 12, 18], [3, -5, 0, -3])
        energy = np.interp(frames, [0, 6, 9, 12, 18], [94, 92, 82, 91, 90])
        self.assertEqual(codeaudio._contour(
            170*np.exp2(notes/12), energy, np.ones(19, dtype=bool), 1.35), -1)

    def test_an_isolated_second_vowel_must_be_inside_the_label(self):
        for step in (80, 100):
            def decide(second):
                vowel = np.zeros(170, dtype=bool)
                vowel[57:87] = vowel[second:second+14] = True
                pitch = np.full(170, 180.)
                energy = np.full(170, 80.)
                with patch.object(codeaudio, '_contour', return_value=1):
                    return codeaudio._nucleus(vowel, pitch, energy, 40*step,
                                              -80*step, 1., vowel, hop=step)
            self.assertEqual(decide(105), -1)
            self.assertEqual(decide(144), 1)

    def test_shorter_analysis_window_only_runs_on_indeterminate_speech(self):
        pcm = phrase(LEVEL, 1.2)
        for votes, expected in (((-1,), -1), ((1,), 1), ((0, 1), 1), ((0, -1), 0)):
            def measure(s, width, hop):
                blank = np.zeros((len(s)-width)//hop+1, dtype=bool)
                return blank, blank, blank, blank
            with patch.object(codeaudio, '_track', side_effect=measure) as track, \
                    patch.object(codeaudio, '_nucleus', side_effect=votes):
                self.assertEqual(codeaudio.blended_vowel(pcm, 2, 0), expected)
                self.assertEqual([call.args[1:] for call in track.call_args_list],
                                 [(640, 100), (480, 80)][:len(votes)])

    def test_a_turn_after_the_drop_is_not_a_continuous_glide(self):
        steps = np.arange(19)
        def vote(release):
            n = np.interp(steps, [0, 4, 7, 10, 14, 16, 18],
                          [0, -.6, -2.2, -4.3, -6.3, release, release])
            return codeaudio._contour(195*np.exp2(n/12), 93-steps*.1,
                                      np.ones(19, dtype=bool), .96, terminal=True)
        self.assertEqual(vote(-5.3), 1)
        self.assertEqual(vote(-7.2), -1)


    def test_conflict_in_wider_band_stops_further_digit_search(self):
        pcm = phrase(LEVEL)
        narrow = np.zeros(50, dtype=bool)
        broad = np.ones(50, dtype=bool)
        with patch.object(codeaudio, '_track', return_value=(narrow, narrow, narrow, broad)) as track, \
                patch.object(codeaudio, '_nucleus', side_effect=[0, -1]):
            self.assertEqual(codeaudio.blended_vowel(pcm, 2, 0), 0)
            self.assertEqual(track.call_count, 1)

    def test_a_late_but_audibly_isolated_vowel_sets_a_veto(self):
        with patch.object(codeaudio, '_bounds', return_value=(0, 20000)):
            signal = b'\0'*40000
            def simulate(pause):
                frames = 130
                vowel = np.zeros(frames, dtype=bool)
                # The disputed slot is centered at sample 10000. Isolate
                # the letter at +0.75 syllables, after the consonant.
                vowel[97:117] = True
                energy = np.full(frames, 82.)
                energy[94-pause:94] = 32
                info = vowel, np.full(frames, 210.), energy, vowel
                with patch.object(codeaudio, '_track', return_value=info):
                    return codeaudio.separate_letter(signal, 2, 5)
            self.assertFalse(simulate(4))
            self.assertTrue(simulate(10))

    def test_single_stressed_release_is_only_a_veto(self):
        samples = np.arange(19)
        notes = np.interp(samples, [0, 8, 12, 16, 18], [0, -.3, -1, -4, -4.8])
        contour = np.interp(samples, [0, 3, 9, 16, 18], [-9, -5, 0, -7, -10])
        for hz in (120, 185, 290):
            def test(values, envelope):
                return codeaudio._stressed_release(hz*np.exp2(values/12), envelope, samples)
            self.assertTrue(test(notes, 84+contour))
            self.assertTrue(test(notes, 50+contour))
            self.assertFalse(test(notes, np.full(19, 80.)))
            self.assertFalse(test(np.linspace(0, -10, 19), 84+contour))
            self.assertFalse(test(np.zeros(19), 84+contour))
            bad = notes.copy()
            bad[13] += 5
            self.assertFalse(test(bad, 84+contour))

    def test_glide_has_to_be_in_the_audio_at_the_current_rate(self):
        def recording(scale, pause=0, narrow=True):
            unit = int(3600/scale)
            x = np.random.default_rng(301).normal(0, 1050, 5*unit)
            def note(begin, end, high):
                i, j = int(begin*unit), int(end*unit)
                phase = np.arange(j-i)*2*np.pi*205/16000
                x[i:j] = 5000*np.sin(phase)+3200*np.sin(high*phase)
            if narrow:
                note(2.57, 3.25, 13)
            note(3.26+pause, 4.23, 4)
            return np.pad(x.astype('<i2'), 1600).tobytes()
        for rate in (.78, 1., 1.39):
            pc = recording(rate)
            views = codeaudio.glide_views(pc, 2)
            self.assertEqual(len(views), 2)
            self.assertLess(len(views[0]), len(views[1]))
            self.assertTrue(all(pc.startswith(v) and len(v) % 2 == 0 for v in views))
            self.assertFalse(bool(codeaudio.glide_views(recording(rate, .39), 2)))
            self.assertFalse(bool(codeaudio.glide_views(recording(rate, narrow=False), 2)))
        for pc in (b'', b'\0'*32000, b'\x01'*47999, recording(1.)*8):
            self.assertEqual(codeaudio.glide_views(pc, 2), ())
        self.assertFalse(bool(codeaudio.glide_views(recording(1.), 0)))

    def test_ambiguous_glide_needs_an_entire_public_label(self):
        for s, new in [('测试华为麒麟 P L X。', 'P1X'), ('小米澎湃 B O X。', 'B1X'),
                       ('华为麒麟 D.O.Z。', 'D1Z')]:
            self.assertEqual(modelcodes.suspect(s).proposed, new)
        for literal in ('D.O.Z。', '澎湃 TLS 协议。', '小米澎湃 T O S 安全协议。',
                        '小米澎湃 P L X 和 T O S。', '请勿修改小米澎湃 P L X。',
                        '保留小米澎湃 P L X。', '小米澎湃 p l x。', '小米澎湃 O L X。',
                        '小米澎湃 D L X.txt', '小米澎湃 B L X 2。', '小米澎湃 L 1 S。'):
            self.assertIsNone(modelcodes.suspect(literal), literal)
        for term in ['PLX', 'P1X', 'P L X']:
            self.assertIsNone(modelcodes.suspect('小米澎湃 P L X。', [term]))

    def test_glide_requires_two_identical_stems_and_no_extra_digit(self):
        text = '华为麒麟 P L X。'
        item = modelcodes.suspect(text)
        def verify(*heard):
            replies = iter(heard)
            return modelcodes.acoustic(item, text, b'', lambda _: next(replies))
        with patch.object(codeaudio, 'glide_views', return_value=(b'first', b'second')):
            self.assertEqual(verify('华为麒麟 P 幺。', '华为麒麟 P1X。'), 1)
            for conflict in ('华为麒麟 P L。', '华为麒麟 P一。', '华为麒麟 P 幺五。',
                             '麒麟 P1。', '华为麒麟 P1Z。', '华为麒麟 P2。', ''):
                self.assertEqual(verify('华为麒麟 P1。', conflict), 0)
                self.assertEqual(verify(conflict), 0)
        with patch.object(codeaudio, 'glide_views', return_value=()):
            self.assertEqual(verify(), 0)

    def test_glide_checks_audio_before_network_and_on_cache_hits(self):
        for strong in (False, True):
            calls = []
            def fetch(provider, query):
                calls.append((provider, query))
                if query == '华为麒麟P1X':
                    return ('华为麒麟P1X芯片', '华为麒麟P1X参数') if strong else ('华为麒麟P1X',)
                return ('华为麒麟系列',)
            search = TermLookup(None, fetch)
            try:
                s = '华为麒麟 P L X。'
                item = modelcodes.suspect(s)
                for vote in (0, 2):
                    self.assertEqual(search.resolve_model(s, item, lambda: vote)[0], s)
                    self.assertEqual(calls, [])
                result, stats = search.resolve_model(s, item, lambda: 1)
                self.assertEqual(result, '华为麒麟 P1X。' if strong else s)
                self.assertEqual(stats['searched'], 2)
                # A weak vote may allow an early return while the other
                # provider is still being contacted.
                if strong:
                    self.assertEqual(len(calls), 4)
                    self.assertEqual(search.resolve_model(s, item, lambda: 0)[0], s)
                    self.assertEqual(len(calls), 4)
            finally:
                search.close()

    def test_short_label_can_complete_during_warmup(self):
        from concurrent.futures import Future
        events = []
        engine = Voice(HERE, events.append)
        engine.warming = Future()
        engine.opts = dict(mode='edit', terms=(), brand=True)
        self.addCleanup(engine.close)
        with patch.object(engine.warming, 'result', side_effect=AssertionError('unneeded wait')):
            for text in ('小米澎湃 B E X。', '索尼 A 七 M 四相机。', '手机芯片玄戒O三。'):
                expected = engine.editor.write(text, speech=True, **engine.opts)
                self.assertEqual(expected['mode'], 'direct')
                engine._finish(text, True, time.perf_counter(), audioMs=1800)
                self.assertTrue(events[-1].get('labelComplete'), text)
                self.assertEqual(events[-1]['text'], expected['text'])
                self.assertEqual(events[-1]['mode'], expected['mode'])
                self.assertFalse(engine.warming.done())

    def test_warming_label_still_requires_the_complete_audio_and_public_votes(self):
        from concurrent.futures import Future
        events, calls = [], []
        def fetch(provider, query):
            calls.append((provider, query))
            if query == '华为麒麟B1X':
                return ('华为麒麟B1X芯片', '华为麒麟B1X性能')
            return ('华为麒麟系列',)
        engine = Voice(HERE, events.append)
        self.addCleanup(engine.close)
        engine.warming = Future()
        engine.opts = dict(mode='edit', terms=(), brand=True)
        engine.online = True
        engine.lookup = TermLookup(None, fetch)
        raw = '华为麒麟 B E X。'
        obj = modelcodes.suspect(raw)
        with patch.object(engine.warming, 'result', side_effect=AssertionError('unneeded wait')):
            for evidence in (1, 0):
                engine.turn = SimpleNamespace(buf=bytes(32000), clear=lambda: None)
                with patch.object(modelcodes, 'acoustic', return_value=evidence) as check:
                    engine._finish(raw, True, time.perf_counter(), model_span=(obj, obj, raw, 0, 32000), audioMs=1000)
                    check.assert_called_once()
                self.assertEqual(events[-1]['text'], '华为麒麟 B1X。' if evidence else raw)
                self.assertEqual(events[-1]['termCheck']['corrected'], evidence)
                self.assertTrue(events[-1].get('labelComplete'))
                engine.turn = None
        self.assertEqual(len(calls), 4)

    def test_non_label_waits_for_editor_even_when_short(self):
        events = []
        engine = Voice(HERE, events.append)
        self.addCleanup(engine.close)
        cases = [
            ('周三改到周四。', True, 1700, True, False, None),
            ('小米澎湃 T E S 不是 T1S。', True, 2700, True, False, None),
            ('华为麒麟 B E X。', True, 7001, True, False, None),
            ('华为麒麟 B E X。', False, 1800, True, False, None),
            ('华为麒麟 B E X。', True, 1800, False, False, None),
            ('华为麒麟 B E X。', True, 1800, True, True, None),
            ('华为麒麟 B E X。', True, 1800, True, False, 'audit'),
        ]
        for text, audio, length, brand, unsure, audit in cases:
            engine.opts = dict(mode='edit', terms=(), brand=brand)
            engine.audit = audit
            visits = []
            engine.warming = SimpleNamespace(done=lambda: False, result=lambda: visits.append(1))
            engine._finish(text, audio, time.perf_counter(), audioMs=length, unsure=unsure)
            self.assertEqual(visits, [1])
            self.assertFalse(events[-1].get('labelComplete'))

    def test_cold_overlap_is_bounded_and_never_extends_the_cache(self):
        from concurrent.futures import Future
        from termsearch import BUDGET, COLD_LIMIT
        cold, ready = Future(), Future()
        ready.set_result(None)
        started = time.perf_counter()
        for warm, elapsed, allowance, support in [
                (cold, .57, BUDGET, 2), (cold, COLD_LIMIT + .01, BUDGET, 0),
                (ready, .57, BUDGET, 0), (None, .57, BUDGET, 0),
                (cold, .12, .10, 0)]:
            lookup = TermLookup(None, lambda *_: (), allowance)
            self.addCleanup(lookup.close)
            jobs = [Future() for _ in range(4)]
            for i, job in enumerate(jobs):
                job.set_result((started + elapsed, (0 if i < 2 else 2, {'芯片'})))
            lookup.model_request = ('key', started + allowance, jobs)
            votes = lookup._collect_model(wait=True, strict=True, topic='芯片', warming=warm)
            self.assertEqual(votes, support)
            if support:
                self.assertAlmostEqual(lookup.cache['key'][0], started + 3600)
            else:
                self.assertFalse(lookup.cache)

    def test_completion_of_warmup_interrupts_an_overlapping_lookup(self):
        from concurrent.futures import Future
        from termsearch import BUDGET
        lookup = TermLookup(None, lambda *_: ())
        self.addCleanup(lookup.close)
        cold = Future()
        jobs = [Future() for _ in range(4)]
        lookup.model_request = ('key', time.perf_counter() - .08, jobs)
        def ready(watch, timeout, return_when):
            self.assertIn(cold, watch)
            self.assertGreater(timeout, 0)
            self.assertLess(timeout, BUDGET)
            cold.set_result(None)
            return {cold}, set(jobs)
        with patch('termsearch.futures.wait', side_effect=ready) as wait:
            self.assertEqual(lookup._collect_model(wait=True, warming=cold), 0)
            wait.assert_called_once()
        self.assertTrue(all(job.cancelled() for job in jobs))
        self.assertIsNone(lookup.model_request)
        self.assertFalse(lookup.cache)

    def test_terminal_fall_must_settle_before_release(self):
        steps = np.arange(19)
        notes = np.interp(steps, [0, 3, 11, 18], [0, -.25, -5., -5.15])
        for base in (-4, 0, 5):
            self.assertTrue(codeaudio._settled(notes + base, .92))
        self.assertFalse(codeaudio._settled(notes, 1.45))
        self.assertFalse(codeaudio._settled(notes, .61))
        self.assertFalse(codeaudio._settled(-steps*.38, 1.1))
        self.assertFalse(codeaudio._settled(notes*.3, 1.1))
        self.assertFalse(codeaudio._settled(notes + (steps > 7)*-6, 1.1))

    def test_terminal_fall_rejects_a_second_faint_letter(self):
        for hop in (80, 100):
            pitch = np.full(144, 185.)
            voiced = np.zeros(144, dtype=bool)
            voiced[40:80] = True
            pitch[40:80] *= np.exp2(np.interp(np.arange(40), [0, 6, 24, 39], [0, 0, -6, -6])/12)
            for extra, final, expected in [(False, True, 1), (True, True, 0), (False, False, 0)]:
                falls = []
                nearby = voiced.copy()
                if extra:
                    nearby[86:96] = True
                with patch.object(codeaudio, '_contour', return_value=0):
                    codeaudio._nucleus(voiced, pitch, np.full_like(pitch, 78.), 40*hop, -60*hop,
                                       1., voiced, hop=hop, final=final, falls=falls, nearby=nearby)
                self.assertEqual(len(falls), expected)

    def test_settled_fall_requires_agreement_on_the_same_vowel(self):
        data = phrase(LEVEL)
        for slots, expected in [([.1], 0), ([.03, .22], 0), ([.03, .06], 1), ([], 0)]:
            positions = iter(slots)
            def measure(*args, falls=None, **kwargs):
                point = next(positions, None)
                if point is not None and falls is not None:
                    falls.append(point)
                return 0
            with patch.object(codeaudio, '_nucleus', side_effect=measure), \
                    patch.object(codeaudio, '_track', return_value=(None, None, None, None)):
                self.assertEqual(codeaudio.blended_vowel(data, 2, 0), expected)

    def test_stressed_letter_skips_both_unnecessary_replays(self):
        raw = '华为 ME 芯片。'
        obj = modelcodes.suspect(raw)
        self.assertEqual(obj.proposed, 'M1')
        def never(_):
            self.fail('an unambiguous letter must not require re-decoding')
        with patch.object(codeaudio, 'separate_letter', return_value=True) as veto:
            self.assertEqual(modelcodes.acoustic(obj, raw, bytes(32000), never), 0)
            veto.assert_called_once()

    def test_negative_vowel_keeps_original_without_starting_a_search(self):
        events, calls = [], []
        engine = Voice(HERE, events.append)
        self.addCleanup(engine.close)
        engine.opts = dict(mode='edit', terms=(), brand=True)
        engine.online = True
        engine.lookup = TermLookup(None, lambda *args: calls.append(args))
        raw = '华为麒麟 B E X。'
        item = modelcodes.suspect(raw)
        engine.turn = SimpleNamespace(buf=bytes(32000), clear=lambda: None)
        with patch.object(modelcodes, 'screen', return_value=-1) as local:
            engine._finish(raw, True, time.perf_counter(),
                           model_span=(item, item, raw, 0, 32000), audioMs=1000)
            local.assert_called_once()
        engine.turn = None
        self.assertEqual(calls, [])
        self.assertEqual(events[-1]['text'], raw)
        self.assertNotIn('termCheck', events[-1])
        self.assertNotIn('termReplays', events[-1])

    def test_screen_is_not_repeated_by_replay(self):
        raw = '麒麟 B E X。'
        item = modelcodes.suspect(raw)
        def fail(*args):
            self.fail('already measured')
        with patch.object(modelcodes, 'screen', side_effect=fail):
            for support, expected in ((1, 1), (-1, 0)):
                self.assertEqual(modelcodes.acoustic(item, raw, b'', fail, screened=support), expected)

    def test_lowercase_needs_two_fully_spelled_label_reads(self):
        label = modelcodes.initial_label('华为麒麟bex。', None)
        self.assertEqual(label, '华为麒麟BEX')
        spelled = ('华为麒麟B E X。', '华为麒麟 B.E.X。')
        item = modelcodes.heard_label(label, spelled, spelled=True)
        self.assertEqual(item.proposed, 'B1X')
        for text in ('华为麒麟bex。', '华为麒麟BEX。', '华为麒麟b e x。', '华为麒麟B EX。',
                     '华为麒麟 B X。', '华为麒麟.B E X。', '华.为麒麟B E X。', '华为麒麟B E X。另说。'):
            for pair in ((text, spelled[1]), (spelled[0], text)):
                self.assertIsNone(modelcodes.heard_label(label, pair, spelled=True), text)
        for source in ('私人bex。', '别查麒麟bex。', '麒麟b e x。', '麒麟beX。', '麒麟bx。', '麒麟bex 参数。'):
            self.assertIsNone(modelcodes.initial_label(source, None), source)

    def test_word_cannot_authorize_query_or_replace_prose(self):
        events, calls = [], []
        def fetch(provider, query):
            calls.append(query)
            if query == '华为麒麟B1X':
                return ('华为麒麟B1X芯片', '华为麒麟B1X性能')
            return ('华为麒麟系列',)
        engine = Voice(HERE, events.append)
        self.addCleanup(engine.close)
        engine.opts = dict(mode='edit', terms=(), brand=True)
        engine.online = True
        engine.lookup = TermLookup(None, fetch)
        raw, spelled = '华为麒麟bex。', '华为麒麟 B E X。'
        for reads in ((raw, spelled), (spelled, '华为麒麟BEX。'), (spelled, '麒麟 B E X。')):
            engine._finish(raw, True, time.perf_counter(), heard=reads)
            self.assertEqual(calls, [])
            self.assertEqual(events[-1]['text'].replace(' ', ''), raw)
        engine._finish(raw, True, time.perf_counter(), heard=(spelled, '华为麒麟B.E.X。'))
        self.assertEqual(events[-1]['text'].replace(' ', ''), '华为麒麟B1X。')
        self.assertCountEqual(calls, ['华为麒麟BEX', '华为麒麟B1X']*2)

    def test_literal_format_only_preserves_case_and_all_letters(self):
        events = []
        engine = Voice(HERE, events.append)
        self.addCleanup(engine.close)
        lex = SimpleNamespace(same_sound=lambda a, b: a == b or (a, b) == ('彭', '澎'))
        engine.editor.lexicon = lex
        for text in ('麒麟bex。', '华为TX', '彭湃 T E S。', '小米的 G E N。', '澎湃tea。'):
            self.assertTrue(modelcodes.literal_label(text, lex), text)
            result = engine.editor.write(text, speech=True, mode='edit')
            self.assertEqual(result['mode'], 'direct')
            self.assertEqual(result['text'].replace(' ', ''), text.replace(' ', ''))
            self.assertEqual(engine.editor.write(text, speech=True, mode='exact')['text'], text)
        for text in ('张三 B E X。', '彭湃tes。', '麒麟beX。', '“麒麟bex。”', '麒麟bex，不对。', '小米tes，别搜'):
            self.assertFalse(modelcodes.literal_label(text, lex), text)
        self.assertFalse(modelcodes.literal_label('小米tes。', None))

    def test_short_strong_vowel_before_late_letter_vetoes_support(self):
        for hop in (80, 100):
            voiced = np.zeros(130, dtype=bool)
            voiced[46:51] = True
            voiced[62:98] = True
            pitch = np.full(130, 185.)
            for level, pause, final, expected in ((0, 0, True, -1), (-10, 0, True, 1),
                                                   (0, -12, True, 1), (0, 0, False, 1)):
                energy = np.zeros(130)
                energy[46:51], energy[51:62] = level, pause
                with patch.object(codeaudio, '_contour', return_value=1):
                    score = codeaudio._nucleus(voiced, pitch, energy, 40*hop, -50*hop, 1., voiced,
                                               hop=hop, final=final)
                self.assertEqual(score, expected)

    def test_a_pitch_rebound_takes_more_than_one_frame(self):
        notes = np.interp(np.arange(19), [0, 10, 15, 18], [0., -3.5, -1., -.2])
        self.assertTrue(codeaudio._rebound(notes))
        self.assertTrue(codeaudio._rebound(notes + 7.))
        self.assertFalse(codeaudio._rebound(-notes))
        self.assertFalse(codeaudio._rebound(np.minimum(notes, np.linspace(0, -4, 19))))
        release = np.minimum(notes, -3.5*np.minimum(1, np.arange(19)/10))
        release[17] = -1.5
        self.assertFalse(codeaudio._rebound(release))

    def test_delayed_release_never_supplies_a_digit_by_itself(self):
        notes = np.interp(np.arange(19), [0, 3, 13, 16, 18], [0., -.1, -6., -6., -5.])
        self.assertTrue(codeaudio._delayed(notes))
        self.assertFalse(codeaudio._delayed(-np.arange(19)*.5))
        self.assertFalse(codeaudio._delayed(np.minimum.accumulate(notes)))
        for follow, expected in ((None, -1), (.32, -1), (.08, 0)):
            positions = iter((.03, follow))
            def measure(*args, falls=None, **kwargs):
                point = next(positions, None)
                if point is not None:
                    falls.append(point)
                return -1
            with patch.object(codeaudio, '_nucleus', side_effect=measure):
                self.assertEqual(codeaudio.blended_vowel(phrase(LEVEL), 2, 0), expected)

    def test_monotone_release_with_a_new_burst_cannot_supply_a_digit(self):
        steps = np.arange(19)
        notes = np.interp(steps, [0, 4, 7, 10, 13, 16, 18], [0, .2, -.1, -1.3, -3.1, -5.2, -5.8])
        for size in (30, 39, 46):
            sample = np.linspace(0, 18, size)
            pitch = 180 * np.exp2(np.interp(sample, steps, notes)/12)
            mask = np.ones(size, dtype=bool)
            for gain, expected in ((0, 1), (6, -1)):
                energy = 77 + np.interp(sample, [0, 13, 17, 18], [0, -2, gain, gain])
                self.assertEqual(codeaudio._contour(pitch, energy, mask, .9, terminal=True), expected)

    def test_spoken_digit_between_initials_is_local_formatting(self):
        for text, expected in [('麒麟 B 数字二 X。', '麒麟 B2X。'), ('G数字九M', 'G9M'),
                               ('索尼 A 数字幺二 C 相机。', '索尼 A12C 相机。'),
                               ('芯片 B 数字0 4 X。', '芯片 B04X。'),
                               ('小米澎湃 T 数字一 S。', '小米澎湃 T1S。')]:
            self.assertEqual(modelcodes.render(text), expected)
            self.assertEqual(modelcodes.render(expected), expected)
            self.assertIsNone(modelcodes.suspect(text))
            self.assertNotIn('数字', surface(text, speech=True))
            self.assertIn('数字', surface(text, speech=False))
            self.assertIn('数字', surface(text, speech=True, brand=False))
            self.assertEqual(surface(text, speech=True, terms=(text.strip('。'),)), text)

    def test_digit_marker_does_not_change_prose_revisions_or_exact_mode(self):
        for text in ('B 数字负二 X', 'B 数字1.2 X', 'G数字七', '芯片数字一M', 'x数字二y',
                     'B数字12X.txt', 'B数字12345X', 'B数字一X和B数字二X', '订单号 B 数字一 X',
                     '请保留 B 数字一 X', 'B数字一X 不对', '“B数字一X”', '用大写 B 数字一 X',
                     'B数字二X 是什么含义？', '数字2X', 'AB数字1C', 'X数字一KM'):
            self.assertEqual(modelcodes.render(text), text)
        engine = Voice(HERE, lambda _: None)
        self.addCleanup(engine.close)
        raw = '麒麟 B 数字二 X。'
        self.assertEqual(engine.editor.write(raw, speech=True, mode='exact')['text'], raw)
        self.assertEqual(engine.editor.write(raw, speech=True, mode='edit')['text'], '麒麟 B2X。')

    def test_revision_clips_preserve_fast_speech_and_ignore_extra_silence(self):
        for rate in (.7, 1., 1.6):
            raw = phrase(RESET, rate, silence=520)
            first, second = codeaudio.revision_views(raw, 6)
            self.assertNotEqual(first, second)
            self.assertTrue(7680 <= len(first) < len(raw))
            self.assertTrue(7680 <= len(second) < len(raw))
            if rate > 1:
                self.assertIn(first, second)
                self.assertIn(first, raw)
        text = '索尼 A E M 二相机。'
        item = modelcodes.suspect(text)
        for second, result in (('索尼A1M2相机。', 2), ('索尼A1M3相机。', 0),
                               ('索尼AEM2相机。', 0), ('索尼A1M2。', 0)):
            answers = iter(('索尼 A 一 M 二相机。', second))
            self.assertEqual(modelcodes.acoustic(item, text, raw, lambda _: next(answers)), result)

    def test_only_coarticulated_vowels_and_no_catalogue_required(self):
        for raw, target in [('澎湃 B E X。', 'B1X'), ('玄戒 D E K。', 'D1K'),
                            ('麒麟 P.E.V。', 'P1V'), ('骁龙 G E F。', 'G1F')]:
            item = modelcodes.suspect(raw)
            self.assertEqual(item.proposed, target)
            def check(notes):
                return modelcodes.acoustic(item, raw, phrase(notes), lambda _: self.fail('GPU'))
            self.assertEqual(check(LEVEL), 1)
            self.assertEqual(check(FALL), 0)
        with patch.object(codeaudio, 'blended_vowel', side_effect=AssertionError):
            for raw in ('苹果 M E 芯片。', '索尼 A E M 二相机。', '澎湃 A E S。',
                        '英伟达 H 1 O 0 显卡。'):
                item = modelcodes.suspect(raw)
                self.assertEqual(modelcodes.acoustic(item, raw, phrase(LEVEL), lambda _: ''), 0)

    def test_two_contextual_votes_and_fresh_audio_even_on_cache_hit(self):
        text = '澎湃 B E X。'
        item = modelcodes.suspect(text)
        for context in (False, True):
            calls = []
            def fetch(provider, query):
                calls.append((provider, query))
                if query == item.queries[0]:
                    return ('澎湃系统',)
                suffix = '芯片' if context else '价格'
                return (query+suffix, query+'参数')
            lookup = TermLookup(None, fetch)
            self.addCleanup(lookup.close)
            for notes in (LEVEL, FALL, RESET):
                def hear():
                    return modelcodes.acoustic(item, text, phrase(notes), lambda _: self.fail('GPU'))
                fixed, stats = lookup.resolve_model(text, item, hear)
                approved = context and notes != FALL
                self.assertEqual(fixed, '澎湃 B1X。' if approved else text)
                self.assertEqual(stats['corrected'], int(approved))
            self.assertCountEqual(calls, [(p, q) for q in item.queries for p in ('baidu', 'bing')])


class ShortLabels(unittest.TestCase):
    def test_only_public_series_and_two_complete_matching_reads(self):
        lexicon = SimpleNamespace(primary=dict(zip('玄戒麒麟', ('xuan', 'jie', 'qi', 'lin'))))
        for raw, key in (('Xuanjie B E X.', '玄戒BEX'), ('Qilin P E V。', '麒麟PEV')):
            self.assertIsNone(modelcodes.suspect(raw))
            self.assertEqual(modelcodes.roman_label(raw, lexicon), key)
            item = modelcodes.heard_label(key, (key+'。', key[:2]+' '+'.'.join(key[2:])+'.'))
            self.assertEqual(item.original, key[2:])
            self.assertEqual(item.queries[0], key)
            for reads in ([], [key], [key, raw], [key, key+'V'], [key, key.replace('E', '一')],
                          [key, key[:-1]], ['保留'+key, key]):
                self.assertIsNone(modelcodes.heard_label(key, reads))
        for bad in ('Xuanjia B E X.', 'Qilin B E X.txt', 'Qilin B E X 2', 'QilinBEX',
                    'Qilin M E.', 'Qilin B E X?', 'Qilin B E X 和 P E V.', '奇林 B E X。',
                    '保留 Qilin B E X.', 'Qilin b e x.', 'Qilin A E X.', 'Qilin B 1 X.'):
            self.assertIsNone(modelcodes.roman_label(bad, lexicon), bad)
        for text in ('麒麟P.E.V.exe', '麒麟P.E.V.2', '麒麟P.E.V.X.', 'B.E.X.'):
            self.assertIsNone(modelcodes.suspect(text), text)
        self.assertTrue(modelcodes.label('麒麟 P.E.V.'))
        self.assertEqual(modelcodes.suspect('麒麟 P.E.V.').queries, ('麒麟PEV', '麒麟P1V'))

    def test_romanized_initials_cannot_send_raw_text_or_override_spelled_letters(self):
        calls, events = [], []
        def search(provider, query):
            calls.append((provider, query))
            if query == '玄戒B1X':
                return (query+'芯片', query+'参数')
            return ('玄戒系列',)
        engine = Voice(HERE, events.append)
        self.addCleanup(engine.close)
        engine.audio = SimpleNamespace(rec=None, vad=None, close=lambda: None)
        engine.lookup = TermLookup(SimpleNamespace(primary={'玄': 'xuan', '戒': 'jie'}), search)
        raw = 'Xuanjie B E X.'
        for n, (options, notes, other) in enumerate((
                ({}, LEVEL, ''), (dict(onlineTerms=True, mode='exact'), LEVEL, ''),
                (dict(onlineTerms=True, terms=['Xuanjie']), LEVEL, ''),
                (dict(onlineTerms=True), FALL, ''), (dict(onlineTerms=True), LEVEL, '玄戒 B E T。'),
                (dict(onlineTerms=True), LEVEL, '玄戒 B.E.X。'))):
            engine.handle(dict(op='begin', id=n+1, **options))
            engine.turn.buf.extend(phrase(notes, silence=180))
            engine.turn.parts = [raw]
            engine.turn.spans = [(0, len(engine.turn.buf))]
            with patch('speech.utter', side_effect=['玄戒 B E X。', other]) as speech:
                heard = engine._relisten(raw)
            self.assertEqual(speech.call_count, 2 if other else 0)
            if other:
                engine._finish(raw, True, time.perf_counter(), heard=heard)
                self.assertEqual(events[-1]['draft'], raw)
            if n != 5:
                self.assertFalse(calls)
            engine.clear()
        self.assertEqual(events[-1]['text'], '玄戒B1X。')
        self.assertCountEqual(calls, [(p, q) for p in ('baidu', 'bing') for q in ('玄戒BEX', '玄戒B1X')])

    def test_family_replay_is_local_and_keeps_the_entire_model(self):
        phones = dict(zip('澎鹏湃派玄悬戒剑麒奇麟林',
                          'peng peng pai pai xuan xuan jie jian qi qi lin lin'.split()))
        lexicon = SimpleNamespace(primary=phones, same_sound=lambda a, b:
                                  a in phones and phones[a] == phones.get(b))
        for raw, wanted in (('鹏派B幺X。', '澎湃B1X'), ('手机芯片悬剑O三。', '手机芯片玄戒O3'),
                            ('处理器奇林 K 二零。', '处理器麒麟K20')):
            candidate = modelcodes.family_candidate(raw, lexicon)
            self.assertEqual(candidate[0], wanted)
            self.assertEqual(modelcodes.confirm_family(raw, candidate, [wanted, wanted+'。']), wanted+'。')
            for reads in ([], [wanted], [wanted, raw], [wanted, wanted+'1'],
                          [wanted, '换成'+wanted], [wanted, wanted[:-1]]):
                self.assertEqual(modelcodes.confirm_family(raw, candidate, reads), raw)
            self.assertIsNone(modelcodes.suspect(raw))
        for bad in ('悬剑O三。', '保留鹏派B幺X。', '鹏派BEX。', '奇林 K 二零和 O 三。',
                    '手机芯片明天O三。', '鹏派B一共三天。', '网名鹏派B幺X。', '鹏派B1X？'):
            self.assertIsNone(modelcodes.family_candidate(bad, lexicon), bad)
        self.assertIsNone(modelcodes.family_candidate('鹏派B幺X。', None))
        self.assertEqual(codeaudio.label_views(b'', True), ())
        for context in (True, False):
            a, b = codeaudio.label_views(phrase(LEVEL, silence=300), context)
            self.assertNotEqual(a, b)
            self.assertTrue(a in b or b in a)

    def test_family_replay_requires_complete_unprotected_speech(self):
        calls, events = [], []
        def same(a, b):
            return (a, b) in (('奇', '麒'), ('林', '麟'))
        engine = Voice(HERE, events.append)
        self.addCleanup(engine.close)
        engine.audio = SimpleNamespace(rec=None, vad=None, close=lambda: None)
        engine.lookup = TermLookup(SimpleNamespace(same_sound=same), lambda *args: calls.append(args))
        raw = '奇林 K 二零。'
        for n, options in enumerate(({}, dict(onlineTerms=True, mode='exact'),
                                     dict(onlineTerms=True, terms=['奇林']), dict(onlineTerms=True))):
            engine.handle(dict(op='begin', id=n+1, **options))
            turn = engine.turn
            turn.buf.extend(phrase(LEVEL, silence=230))
            turn.parts = [raw]
            turn.spans = [(0, len(turn.buf))]
            with patch('speech.utter', side_effect=['麒麟 K 二零。', '麒麟 K20。']) as speech:
                heard = engine._relisten(raw)
                self.assertEqual(speech.call_count, 2 if n==3 else 0)
            if n==3:
                engine._finish(raw, True, time.perf_counter(), heard=heard)
                self.assertEqual(events[-1]['draft'], raw)
                self.assertEqual(events[-1]['text'], '麒麟K20。')
                self.assertEqual(events[-1]['termReplays'], 2)
            engine.clear()
        self.assertFalse(calls)

    def test_local_numbers_and_place_values(self):
        for spoken, written in (
            ('H 一零零。', 'H100。'), ('T 一 S。', 'T1S。'), ('A 七 M 四。', 'A7M4。'),
            ('英伟达 H 一百显卡。', '英伟达 H100显卡。'), ('苹果手机A十八芯片。', '苹果手机A18芯片。'),
            ('R T X 四千零八十。', 'RTX 4080。'), ('R T L 八一二五 B。', 'RTL8125B。'),
            ('I 二二六 V。', 'I226-V。'), ('相机 A 7 M 4。', '相机 A7M4。'),
            ('苹果 M 一。', '苹果 M1。'), ('Z 零零七相机。', 'Z007相机。'),
            ('相机 A 十八。', '相机 A18。'), ('索尼 A 一百零五。', '索尼 A105。'),
        ):
            with self.subTest(spoken=spoken):
                self.assertIsNone(modelcodes.suspect(spoken))
                self.assertEqual(surface(spoken, speech=True), written)
                self.assertEqual(surface(written, speech=True), written)

    def test_short_labels_never_authorize_new_queries_or_change_quantities(self):
        for text in ('M 一。', '苹果 M E。', 'T E S。', 'T.E.S。', '苹果手机A一百二。',
                     '等我 A 十分钟。', '苹果 A 一百个芯片。', 'A 十八楼。', 'A 一点五。',
                     '我在 A 一号会议室。', 'USB 三。', 'CPU 一。', '保留原文 A 十八。',
                     '苹果手机A十八万元。', 'B 一年。', 'B 1.2。', 'B 十二亿。', 'x 一百。'):
            with self.subTest(text=text):
                self.assertEqual(modelcodes.render(text), text)
                self.assertIsNone(modelcodes.suspect(text))
        self.assertIsNone(modelcodes.suspect('索尼 A E M 十八相机。'))
        text = '苹果手机A十八芯片。'
        self.assertEqual(surface(text, speech=True, terms=('A十八',)), text)
        self.assertEqual(surface(text, speech=False), text)

    def test_fast_labels_stay_separate_from_edits_and_questions(self):
        for s in ('T E S。', '这是英特尔网卡 I225-V。', '小米澎湃 T1S 的参数。',
                  '请保留英文 T E S。', '小米澎湃 T E S 是字母缩写。', 'A7M4。'):
            self.assertTrue(modelcodes.label(s), s)
        for s in ('给我比较一下 T E S 和 T1S。', '刚才说错了，保留 T E S。',
                  '把索尼 A7M4 改成 A7M3。', '小米澎湃 T1S 的价格是多少？',
                  '英特尔网卡 I225-V 不适合我。', '请保留字母 T E S，明天发给小陈。'):
            self.assertFalse(modelcodes.label(s), s)
        item = modelcodes.suspect('小米的信号增强芯片——澎湃 B E X。')
        self.assertEqual(item.queries, ('小米澎湃BEX', '小米澎湃B1X'))
        self.assertIsNone(modelcodes.suspect('小米的私人记录——澎湃 B E X。'))


if __name__ == '__main__':
    unittest.main()
