// حماية السيرفر المحلي: البرنامج بيرد على نافذته هو بس.
// أي موقع مفتوح في المتصفح ممكن يبعت طلب لـ127.0.0.1، فبنتأكد من العنوان (Host)
// ومن مصدر الطلب (Origin / Sec-Fetch-Site) قبل أي مسار.
function localGuard(port) {
  const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
  const origins = new Set(Array.from(hosts).map(h => 'http://' + h));
  return (req, res, next) => {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    const host = String(req.headers.host || '').toLowerCase();
    const origin = req.headers.origin;
    const site = String(req.headers['sec-fetch-site'] || '');
    const data = !/^(GET|HEAD)$/.test(req.method) || /^\/(api|download)\//i.test(req.path);
    const foreign = !hosts.has(host)
      || (data && origin !== undefined && !origins.has(String(origin).toLowerCase()))
      || (data && (site === 'cross-site' || site === 'same-site'));
    if (foreign) return res.status(403).json({ error: 'الطلب مرفوض — جاي من برّه نافذة البرنامج', code: 'FOREIGN_REQUEST' });
    next();
  };
}
module.exports = { localGuard };
