export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Uploads are not supported', {status:405,headers:{Allow:'GET, HEAD'}});
    if (path !== '/api/release') return new Response('Not found',{status:404});
    if (!env.DB) return Response.json({error:'Metadata unavailable'},{status:503});
    try {
      // A primary-key lookup: at most one returned row, no public write endpoint.
      const release = await env.DB.prepare('SELECT version, source_url FROM releases WHERE id = 1').first();
      return Response.json(release || {},{headers:{'Cache-Control':'public, max-age=3600','Cross-Origin-Resource-Policy':'same-origin'}});
    } catch { return Response.json({error:'Metadata temporarily unavailable'},{status:503}); }
  }
};
