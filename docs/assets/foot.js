/* footer: a live GMT+7 clock, and the wordmark's one-time rise (same as latent.zadkhamaya.xyz/ai-video) */
(function () {
  var clock = document.getElementById('clock');
  if (clock) {
    var fmt;
    try { fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); } catch (e) { fmt = null; }
    var tick = function () {
      var now = new Date();
      var s = fmt ? fmt.format(now) : new Date(now.getTime() + 7 * 3600e3).toISOString().slice(11, 19);
      clock.textContent = s;
      clock.setAttribute('datetime', s);
    };
    tick();
    setInterval(tick, 1000);
  }
  var foot = document.querySelector('.foot');
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (foot && 'IntersectionObserver' in window && !still) {
    foot.classList.add('pre');
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { foot.classList.add('in'); io.disconnect(); } });
    }, { threshold: 0.35 });
    io.observe(foot);
  }
})();
