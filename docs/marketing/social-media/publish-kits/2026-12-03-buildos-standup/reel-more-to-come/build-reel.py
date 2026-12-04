#!/usr/bin/env python3
# docs/marketing/social-media/publish-kits/2026-12-03-buildos-standup/reel-more-to-come/build-reel.py
"""Cuts the "more to come" reel from DJ's two bin clips and his pump-up audio.

usage: python3 build-reel.py [IMG_3864.MOV] [IMG_3865.MOV] [pumpup-vibes.wav]   (defaults: ~/Downloads)
Writes:
  more-to-come.mp4                              standalone 9:16 Reel, opens on the Claude usage screenshot
  ../carousel-v2/slides/07-more-to-come.mp4     3:4 carousel slide, no screenshot (the carousel shows it on slide 6)
  ../carousel-v2/slides-9x16/07-more-to-come.mp4  same slide at 9:16, for the tall carousel set
The iPhone clips are HDR; macOS avconvert makes standard-color copies first.

Timeline:
  [standalone only: usage screenshot card]  beat (DJ's beatbox)  ->  can crack on a beat as the lid pops
  ->  slurp + "ahh"  ->  10 throws, each cut shorter (0.9s down to 0.35s)  ->  last throw, lid slam
  ->  "more to come." + the yell, cut off mid-yell as the reel ends.
"""
import os, shutil, subprocess, sys, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
DL = os.path.expanduser('~/Downloads')
SRC_A = sys.argv[1] if len(sys.argv) > 1 else f'{DL}/IMG_3864.MOV'
SRC_B = sys.argv[2] if len(sys.argv) > 2 else f'{DL}/IMG_3865.MOV'
PUMP = sys.argv[3] if len(sys.argv) > 3 else f'{DL}/pumpup-vibes.wav'

# IMG_3864: the lid pops open at 3.0s; the bin video runs to 5.5s before the throws.
POP_SRC, OPEN_END = 3.0, 5.5
# When each can lands in IMG_3864 (seconds), measured from the clank in the audio.
THROWS = [7.83, 9.75, 11.95, 16.13, 18.69, 21.01, 23.17, 25.03, 27.22, 31.24]
SPEED = (0.9, 0.35)                     # first throw's length -> last throw's length
# IMG_3865: last throw, then the lid slams at 2.9s.
CLOSE_FROM, SLAM = 0.9, 2.9
# pumpup-vibes.wav: beat hits at 0.84 1.03 1.2 1.44 1.83 2.0 2.22 2.41 2.62 3.01 3.39 3.79 3.97 4.16 4.55 ...
# the yell "YA-YO" starts ~6.2s.
YELL = (6.2, 6.85)                      # "YA" and the start of "YO", then cut
YELL_AFTER_SLAM = 0.3
GAIN = {'beat': 18, 'clip_open': -10, 'crack': -2, 'sip': 2, 'yell': -7}  # dB

# Each version: where the beat starts, which beat hit the lid pop lands on, and (standalone) which hit
# the screenshot card cuts to video on. Every cut and the pop land on a beat.
VERSIONS = {
    'carousel': dict(beat_from=1.01, pop_hit=3.01, card_until_hit=None, top_text=True),
    'standalone': dict(beat_from=0.80, pop_hit=4.55, card_until_hit=3.39, top_text=False),
    # Same as standalone, plus: the reel ends on "YA" and opens on "-YO" so the replay loops seamlessly,
    # and a usage bar climbs 18% -> 100% as the throws speed up.
    'loop-meter': dict(beat_from=0.80, pop_hit=4.55, card_until_hit=3.39, top_text=False, loop_yell=True, meter=True),
}
YA_END, YO = 6.60, (6.60, 7.0)          # the gap between "YA" and "YO" in pumpup-vibes.wav


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, **kw)


def ramp(n, a, b):
    return [a + (b - a) * i / (n - 1) for i in range(n)]


def build(a, b, out, beat_from, pop_hit, card_until_hit, top_text, loop_yell=False, meter=False):
    pop = pop_hit - beat_from                       # lid pop, seconds into the reel
    card = (card_until_hit - beat_from) if card_until_hit else 0.0
    open_from = POP_SRC - (pop - card)              # video starts this far before the pop
    A = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo'
    V = 'fps=30,scale=1080:1920,setsar=1,format=yuv420p'

    v, au, labels = [], [], []
    def seg(inp, start, end, i, gain_db=0):
        v.append(f'[{inp}:v]trim={start:.3f}:{end:.3f},setpts=PTS-STARTPTS,{V}[v{i}]')
        d = end - start
        au.append(f'[{inp}:a]atrim={start:.3f}:{end:.3f},asetpts=PTS-STARTPTS,volume={gain_db}dB,'
                  f'afade=t=in:d=0.01,afade=t=out:st={max(d - 0.02, 0):.3f}:d=0.02,{A}[a{i}]')
        labels.append(f'[v{i}][a{i}]')
        return d

    t = 0.0
    if card:
        v.append(f'[7:v]trim=0:{card:.3f},setpts=PTS-STARTPTS,{V}[vcard]')
        au.append(f'anullsrc=r=48000:cl=stereo,atrim=0:{card:.3f},{A}[acard]')
        labels.append('[vcard][acard]')
        t = card
    t += seg(0, open_from, OPEN_END, 0, GAIN['clip_open'])
    open_end_at = t
    throw_starts = []
    for i, (land, d) in enumerate(zip(THROWS, ramp(len(THROWS), *SPEED)), 1):
        pre = min(0.3, d * 0.6)          # the can is only in frame ~0.25s before it lands
        throw_starts.append(t)
        t += seg(0, land - pre, land - pre + d, i)
    close_start = t
    slam_at = close_start + (SLAM - CLOSE_FROM)
    yell_at = slam_at + YELL_AFTER_SLAM
    yell = (YELL[0], YA_END) if loop_yell else YELL
    end = yell_at + (yell[1] - yell[0])
    seg(1, CLOSE_FROM, CLOSE_FROM + (end - close_start), len(THROWS) + 1)
    more_at = slam_at - 0.2

    overlays = [f'{"".join(labels)}concat=n={len(labels)}:v=1:a=1[vc][ac]']
    if top_text:
        overlays += ['[5:v]format=rgba,setpts=PTS-STARTPTS[t1]', '[vc][t1]overlay=0:0:eof_action=pass[vt]']
    else:
        overlays += ['[vc]null[vt]']
    vt_final = '[vt]'
    if meter:
        # One bar image per throw (inputs 8..17), each shown from its throw's cut until the next one.
        bounds = throw_starts + [slam_at]
        prev = '[vt]'
        for k in range(10):
            nxt = f'[vm{k}]'
            overlays += [f'[{8 + k}:v]format=rgba[m{k}]',
                         f"{prev}[m{k}]overlay=0:0:enable='between(t,{bounds[k]:.3f},{bounds[k + 1] - 0.001:.3f})'{nxt}"]
            prev = nxt
        vt_final = prev
    overlays += [f'[6:v]format=rgba,setpts=PTS-STARTPTS+{more_at:.3f}/TB[t2]',
                 f'{vt_final}[t2]overlay=0:0:eof_action=pass,format=yuv420p[v]']
    fc = ';\n'.join(v + au + overlays + [
        # beat: from its start up to the lid pop, which lands on a beat hit
        f'[4:a]atrim={beat_from:.3f}:{beat_from + pop:.3f},asetpts=PTS-STARTPTS,'
        f'volume={GAIN["beat"]}dB,afade=t=in:d=0.01,afade=t=out:st={pop - 0.03:.3f}:d=0.03,{A}[beat]',
        # can crack: the file's crack is 1.4s in; land it on the lid pop
        f'[2:a]volume={GAIN["crack"]}dB,adelay={int((pop - 1.4) * 1000)}:all=1,{A}[crack]',
        f'[3:a]atrim=0.4:1.5,asetpts=PTS-STARTPTS,volume={GAIN["sip"]}dB,'
        f'adelay={int((pop + 0.6) * 1000)}:all=1,{A}[slurp]',
        f'[3:a]atrim=3.8:4.45,asetpts=PTS-STARTPTS,volume={GAIN["sip"]}dB,'
        f'adelay={int((pop + 1.75) * 1000)}:all=1,{A}[ahh]',
        # the yell, hard-cut at the end of the reel
        f'[4:a]atrim={yell[0]}:{yell[1]},asetpts=PTS-STARTPTS,volume={GAIN["yell"]}dB,'
        f'afade=t=in:d=0.02,afade=t=out:st={yell[1] - yell[0] - 0.008:.3f}:d=0.008,'
        f'adelay={int(yell_at * 1000)}:all=1,{A}[yell]',
    ] + ([
        # "-YO" opens the reel, finishing the yell the last loop cut off
        f'[4:a]atrim={YO[0]}:{YO[1]},asetpts=PTS-STARTPTS,volume={GAIN["yell"]}dB,afade=t=in:d=0.004,{A}[yo]',
        '[ac][beat][crack][slurp][ahh][yell][yo]amix=inputs=7:normalize=0:duration=first,'
        'alimiter=limit=0.84:level=false[a]',
    ] if loop_yell else [
        '[ac][beat][crack][slurp][ahh][yell]amix=inputs=6:normalize=0:duration=first,'
        'alimiter=limit=0.84:level=false[a]',
    ]))
    T = Path(out).parent
    mix = str(T / 'mix.mov')
    run(['ffmpeg', '-v', 'error', '-y', '-i', a, '-i', b,
         '-i', str(HERE / 'sfx/canopen.mp3'), '-i', str(HERE / 'sfx/sip.mp3'), '-i', PUMP,
         '-loop', '1', '-t', f'{open_end_at:.3f}', '-i', str(HERE / 'text-reset.png'),
         '-loop', '1', '-t', f'{end - more_at:.3f}', '-i', str(HERE / 'text-more.png'),
         '-loop', '1', '-t', f'{max(card, 0.1):.3f}', '-i', str(HERE / 'card-limits.png'),
         *[x for k in range(10) for x in ('-loop', '1', '-t', f'{end:.3f}', '-i', str(HERE / f'meter-{k}.png'))],
         '-filter_complex', fc, '-map', '[v]', '-map', '[a]', '-r', '30', '-t', f'{end:.3f}',
         '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-profile:v', 'high',
         '-c:a', 'pcm_s16le', '-f', 'mov', mix])

    # Bring the whole mix to Instagram loudness (~-14 LUFS) with one static gain, peaks kept under -1 dB.
    r = run(['ffmpeg', '-hide_banner', '-i', mix, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
            capture_output=True, text=True)
    summary = r.stderr[r.stderr.rfind('Summary'):]
    lufs = float(summary.split('I:')[1].split('LUFS')[0])
    peak = float(summary.split('Peak:')[1].split('dBFS')[0])
    gain = min(-14 - lufs, -1.0 - peak)
    run(['ffmpeg', '-v', 'error', '-y', '-i', mix, '-c:v', 'copy', '-af', f'volume={gain:.2f}dB',
         '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', str(out)])
    os.remove(mix)
    print(f'{Path(out).name}: {end:.2f}s | card {card:.2f}s | pop {pop:.2f}s | slam {slam_at:.2f}s | '
          f'yell {yell_at:.2f}s | {lufs:.1f} LUFS, peak {peak:.1f} dBFS')


def main():
    with tempfile.TemporaryDirectory() as T:
        a, b = f'{T}/a.mov', f'{T}/b.mov'
        for src, dst in [(SRC_A, a), (SRC_B, b)]:
            run(['avconvert', '--source', src, '--preset', 'Preset1920x1080', '--output', dst, '--replace'],
                stdout=subprocess.DEVNULL)
        run(['node', str(HERE / 'make-text.cjs')])

        build(a, b, HERE / 'more-to-come.mp4', **VERSIONS['standalone'])
        build(a, b, HERE / 'more-to-come-loop-meter.mp4', **VERSIONS['loop-meter'])

        # 3:4 cut for the carousel (every carousel item takes the first slide's shape).
        # Center crop keeps "weekly limit reset." near the top and "more to come." in the middle.
        tall = Path(T) / 'carousel-9x16.mp4'
        build(a, b, tall, **VERSIONS['carousel'])
        carousel = HERE.parent / 'carousel-v2' / 'slides' / '07-more-to-come.mp4'
        run(['ffmpeg', '-v', 'error', '-y', '-i', str(tall), '-vf', 'crop=1080:1440:0:240',
             '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
             '-c:a', 'copy', '-movflags', '+faststart', str(carousel)])
        print('carousel video:', carousel)
        # The tall carousel set (for posting through the Reels editor) takes the 9:16 cut as is.
        tall_slide = HERE.parent / 'carousel-v2' / 'slides-9x16' / '07-more-to-come.mp4'
        tall_slide.parent.mkdir(exist_ok=True)
        shutil.copyfile(tall, tall_slide)
        print('tall carousel video:', tall_slide)
        for p in ['text-reset.png', 'text-more.png', 'card-limits.png'] + [f'meter-{k}.png' for k in range(10)]:
            (HERE / p).unlink(missing_ok=True)


if __name__ == '__main__':
    main()
