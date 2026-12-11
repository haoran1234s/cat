/**
 * 程序化 Web Audio 呼噜声合成器：
 * 离线生成 9 秒无缝循环呼噜音频（双声部基频谐波 + 喉部颗粒噪声 + 呼气气流噪声 + 590Hz 低通滤波），
 * 按抚摸压力动态平滑调整音量增益，组件卸载时完整释放 AudioContext。
 */

interface WebkitAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

function breathBand(
  gain: number,
  a1: number,
  a2: number,
  b1: number,
  b2: number
): () => number {
  let z1 = 0;
  let z2 = 0;
  let w1 = 0;
  let w2 = 0;
  return () => {
    const x = gain * (2 * Math.random() - 1);
    const y = x + z1;
    z1 = 2 * x - a1 * y + z2;
    z2 = x - a2 * y;
    const out = y + w1;
    w1 = -2 * y - b1 * out + w2;
    w2 = y - b2 * out;
    return out;
  };
}

function makePurrBuffer(ctx: AudioContext): AudioBuffer {
  const rate = 24000;
  const clip = ctx.createBuffer(1, 9 * rate, rate);
  const data = clip.getChannelData(0);
  const throatNoise = breathBand(
    0.031123062,
    -1.840968141,
    0.858616601,
    -1.968871069,
    0.96963571
  );
  const airNoise = breathBand(
    0.045636007,
    -1.796412445,
    0.83151183,
    -1.941966293,
    0.945405516
  );
  const drift =
    "ULHHNTVELQZWEPWNBXNTXJIFZOVAEDRMQYRCZBWNUCRXWQGLFYEMHUFFAICVOKFVULWOOZHJRBNEISTXRYFGWGQAONCBBGJGDGZC";
  const tau = 2 * Math.PI;
  let phase = 0;
  let noise = 0;

  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    const a = Math.sin((t * tau) / 3);
    const b = Math.sin(tau * (t / 3 + 0.07 * Math.sin((t * tau) / 7)));
    const pos = (t + 1) / 0.11;
    const j = Math.floor(pos);
    const v = drift.charCodeAt(j);
    const wobble = (v - 65 + (drift.charCodeAt(j + 1) - v) * (pos - j)) * 0.056 - 0.7;

    phase +=
      (tau * (24.1 + 0.725 * a + 0.175 * Math.sin((t * tau) / 1.5) + 0.7 * b + 0.3 * wobble)) /
      rate;
    const h = Math.sin(phase);
    const pulse = (1 + h) * 0.5;
    const sq = pulse * pulse;
    const cube = sq * pulse;
    noise = 0.6561 * noise + 0.2432 * (2 * Math.random() - 1);

    const bright = 0.28 * h + 0.16 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase);
    const deep =
      0.35 * h +
      0.19 * Math.sin(2 * phase + 0.2) +
      0.064 * Math.sin(3 * phase + 0.4) +
      0.038 * Math.sin(4 * phase + 0.6) +
      0.023 * Math.sin(5 * phase + 0.8);
    const aVoice =
      (bright * (0.6 + 0.4 * cube) + noise * (0.2 + 0.74 * cube)) *
      (0.31 + 0.4 * Math.abs(a) + 0.19 * Math.max(0, a));
    const rasp = 0.043 * throatNoise() * (0.38 + 0.62 * sq);
    const air = 0.009 * airNoise() * (0.18 + 0.82 * Math.max(0, -b) ** 2);
    const bVoice =
      (deep * (0.69 + 0.31 * sq) + rasp + air) *
      (0.37 + 0.38 * Math.abs(b) + 0.16 * Math.max(0, b));
    const edge = Math.min(1, i / (rate * 0.09), (data.length - 1 - i) / (rate * 0.09));
    data[i] = 0.5 * (aVoice + bVoice) * edge;
  }
  return clip;
}

/** 呼噜声播放与按压响应控制器。 */
export class PurrAudio {
  enabled = false;
  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private target: number | null = null;

  async toggle(): Promise<boolean> {
    if (!this.context) {
      const AudioCtor =
        window.AudioContext || (window as WebkitAudioWindow).webkitAudioContext;
      if (!AudioCtor) throw new Error("audio unavailable");
      const ctx = new AudioCtor();
      this.context = ctx;
      const clip = makePurrBuffer(ctx);
      const source = ctx.createBufferSource();
      source.buffer = clip;
      source.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const low = ctx.createBiquadFilter();
      low.type = "lowpass";
      low.frequency.value = 590;
      source.connect(low).connect(gain).connect(ctx.destination);
      source.start();
      this.source = source;
      this.gain = gain;
    }
    await this.context.resume();
    this.enabled = !this.enabled;
    this.update(0, true);
    return this.enabled;
  }

  update(value: number, immediate = false): void {
    if (!this.context || !this.gain) return;
    const target = this.enabled && !document.hidden ? 0.05 + 0.58 * value : 0;
    if (immediate || Math.abs(target - (this.target ?? -1)) > 0.008) {
      this.target = target;
      this.gain.gain.setTargetAtTime(target, this.context.currentTime, immediate ? 0.1 : 0.24);
    }
  }

  /** 轻摇羽毛逗猫棒时触发清脆微弱的小铜铃音（仅在呼噜声开启时发声）。 */
  playBellChime(intensity: number): void {
    if (!this.enabled || !this.context || document.hidden) return;
    const ctx = this.context;
    const now = ctx.currentTime;
    const vol = Math.min(0.08, Math.max(0.012, intensity * 0.065));
    const freqs = [2480, 3720];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freqs[i] * (0.98 + Math.random() * 0.04), now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(vol / (i + 1), now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24 - i * 0.06);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.26);
    }
  }

  /** 显式释放音频节点与 AudioContext 资源。 */
  destroy(): void {
    this.enabled = false;
    try {
      this.source?.stop();
      this.source?.disconnect();
      this.gain?.disconnect();
    } catch {
      // 忽略已停止节点的清理异常
    }
    this.source = null;
    this.gain = null;
    if (this.context) {
      void this.context.close().catch(() => {});
      this.context = null;
    }
    this.target = null;
  }
}
