import { Game } from './game/game';

const game = new Game(document.getElementById('view') as HTMLCanvasElement, document.getElementById('ui') as HTMLElement);
void game.boot();

// Handle for automated checks: ?debug exposes the running game.
if (new URLSearchParams(location.search).has('debug')) (window as unknown as { game: Game }).game = game;
