import { Game } from './game/game';

const game = new Game(document.getElementById('view') as HTMLCanvasElement, document.getElementById('ui') as HTMLElement);
game.boot();

// ?debug exposes the running game to automated checks and records the movement of the body with the key N.
if (new URLSearchParams(location.search).has('debug')) {
  (window as unknown as { game: Game }).game = game;
  void import('./game/recorder').then((m) => new m.Recorder(game));
}
