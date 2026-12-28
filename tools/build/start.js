// Part of the page: fetches the program and tries again when the line breaks. Runs before anything else is there.
(function () {
  var url = '__PROGRAM__';
  var size = __SIZE__;
  var box = document.getElementById('first');
  var last = performance.now();
  var pauses = [400, 900, 1800, 3000, 4500];
  var english = false;
  try {
    english = JSON.parse(localStorage.getItem('skier.settings.v1') || '{}').language === 'en';
  } catch (e) {}
  var texts = english
    ? ['No connection', 'The game could not be downloaded. Check your internet connection.', 'Try again']
    : ['Spojenie vypadlo', 'Hru sa nepodarilo stiahnuť. Skontroluj pripojenie na internet.', 'Skúsiť znova'];
  function wait(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }
  // Reads the whole program into the cache of the browser, from where the import takes it.
  async function pull(from) {
    var stop = new AbortController();
    var mine = performance.now();
    var timer = setInterval(function () { if (performance.now() - mine > 8000) stop.abort(); }, 500);
    var got = 0;
    try {
      var answer = await fetch(from, { signal: stop.signal });
      if (!answer.ok) throw new Error('HTTP ' + answer.status);
      var body = answer.body.getReader();
      for (;;) {
        var part = await body.read();
        if (part.done) break;
        got += part.value.length;
        last = mine = performance.now();
      }
      if (got !== size) throw new Error('broke off');
    } finally {
      clearInterval(timer);
    }
  }
  async function start() {
    var tries = 0;
    var from = url;
    box.hidden = true;
    last = performance.now();
    for (;;) {
      try {
        await pull(from);
        await import(from);
        return;
      } catch (e) {
        // The program itself has begun: what went wrong is not the line.
        if (document.getElementById('ui').childElementCount) return console.error(e);
      }
      if (performance.now() - last > 14000 || tries > 12) break;
      await wait(pauses[Math.min(tries, 4)]);
      tries++;
      // A browser may remember that an address did not work.
      from = url + '?' + tries;
    }
    box.hidden = false;
    box.querySelector('h2').textContent = texts[0];
    box.querySelector('p').textContent = texts[1];
    var button = box.querySelector('button');
    button.querySelector('strong').textContent = texts[2];
    button.onclick = start;
    button.focus();
  }
  clearInterval(window.pageWatch);
  try {
    sessionStorage.removeItem('skier.page');
  } catch (e) {}
  start();
})();
