// First thing in the page: when the page itself breaks off, it is fetched again. start.js ends the watch.
(function () {
  var key = 'skier.page';
  var ended = 0;
  var length = 0;
  var quiet = 0;
  window.pageWatch = setInterval(function () {
    var page = performance.getEntriesByType('navigation')[0];
    var now = document.documentElement.innerHTML.length;
    quiet = now === length ? quiet + 1 : 0;
    length = now;
    if (page && page.responseEnd > 0) ended++;
    if (ended < 4 && quiet < 10) return;
    clearInterval(window.pageWatch);
    try {
      var tries = Number(sessionStorage.getItem(key)) + 1;
      sessionStorage.setItem(key, String(tries));
      if (tries < 8) location.reload();
    } catch (e) {}
  }, 500);
})();
