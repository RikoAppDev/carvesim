import { Game } from './game/game';
import { NoGraphics } from './render/world-renderer';
import { cannotDraw } from './ui/lost';

const ui = document.getElementById('ui') as HTMLElement;
try {
  const game = new Game(document.getElementById('view') as HTMLCanvasElement, ui);
  game.boot();

  // ?debug exposes the running game to automated checks and records the movement of the body with the key N.
  if (new URLSearchParams(location.search).has('debug')) {
    (window as unknown as { game: Game }).game = game;
    void import('./game/recorder').then((m) => new m.Recorder(game));
  }
} catch (e) {
  if (!(e instanceof NoGraphics)) throw e;
  cannotDraw(ui);
}
