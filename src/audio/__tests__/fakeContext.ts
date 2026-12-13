/**
 * A stand-in for an OfflineAudioContext, enough to drive the engine in Node. It renders nothing;
 * it records the sources each play starts and the buffers they carry, so a test can tell a sound
 * that would be heard from one that schedules nothing.
 */

class FakeParam {
  value: number;
  constructor(v = 0) {
    this.value = v;
  }
  setValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  linearRampToValueAtTime() {
    return this;
  }
  exponentialRampToValueAtTime() {
    return this;
  }
  setTargetAtTime() {
    return this;
  }
  setValueCurveAtTime() {
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}

class FakeNode {
  readonly numberOfInputs = 1;
  readonly outputs: (FakeNode | FakeParam)[] = [];
  constructor(readonly ctx: FakeContext) {}
  connect(dest: FakeNode | FakeParam) {
    this.outputs.push(dest);
    return dest;
  }
  disconnect() {
    this.outputs.length = 0;
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam(1);
}

class FakeFilter extends FakeNode {
  type = 'lowpass';
  readonly frequency = new FakeParam(350);
  readonly Q = new FakeParam(1);
}

class FakePanner extends FakeNode {
  readonly pan = new FakeParam(0);
}

class FakeShaper extends FakeNode {
  curve: Float32Array | null = null;
  oversample = 'none';
}

export class FakeBuffer {
  readonly duration: number;
  private readonly data: Float32Array[];
  constructor(readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number) {
    this.duration = length / sampleRate;
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(ch: number) {
    return this.data[ch];
  }
  copyToChannel(src: Float32Array, ch: number) {
    this.data[ch].set(src.subarray(0, this.length));
  }
}

class FakeSource extends FakeNode {
  onended: (() => void) | null = null;
  started = false;
  constructor(ctx: FakeContext) {
    super(ctx);
  }
  start() {
    this.started = true;
    this.ctx.started.push(this);
  }
  stop() {}
}

export class FakeBufferSource extends FakeSource {
  buffer: FakeBuffer | null = null;
  loop = false;
  readonly playbackRate = new FakeParam(1);
}

export class FakeOscillator extends FakeSource {
  type = 'sine';
  readonly frequency = new FakeParam(440);
}

export class FakeContext {
  readonly sampleRate: number;
  currentTime = 0;
  state = 'running';
  readonly destination: FakeNode;
  /** Every source started, in order. */
  readonly started: FakeSource[] = [];

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.destination = new FakeNode(this);
  }
  createGain() {
    return new FakeGain(this);
  }
  createBiquadFilter() {
    return new FakeFilter(this);
  }
  createStereoPanner() {
    return new FakePanner(this);
  }
  createWaveShaper() {
    return new FakeShaper(this);
  }
  createBufferSource() {
    return new FakeBufferSource(this);
  }
  createOscillator() {
    return new FakeOscillator(this);
  }
  createBuffer(ch: number, length: number, sr: number) {
    return new FakeBuffer(ch, length, sr);
  }
}

/** Largest sample of a one-shot (not looped noise) buffer source, or 0. */
export function sourcePeak(s: FakeSource): number {
  if (!(s instanceof FakeBufferSource) || !s.buffer || s.loop) return 0;
  let p = 0;
  for (let ch = 0; ch < s.buffer.numberOfChannels; ch++) {
    const d = s.buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) p = Math.max(p, Math.abs(d[i]));
  }
  return p;
}

/** True when a started source would make sound: a non-silent one-shot, or noise or an oscillator. */
export function audible(s: FakeSource): boolean {
  return s instanceof FakeOscillator || (s instanceof FakeBufferSource && (s.loop || sourcePeak(s) > 1e-4));
}

export const asContext = (c: FakeContext) => c as unknown as BaseAudioContext;
