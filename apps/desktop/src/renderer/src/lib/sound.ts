/**
 * A short low buzz when a scan fails. The scanner itself beeps on every read, so without this
 * a cashier who is looking at the customer does not notice that the product was not added.
 */
let ctx: AudioContext | null = null;

export function errorBuzz(): void {
  try {
    ctx ??= new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 180;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    /* no sound card: the message on screen is enough */
  }
}
