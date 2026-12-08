/**
 * Page publique d'un lien d'invitation de l'app, avec aperçu enrichi.
 *
 *   /g/ABC123   rejoindre un groupe       (code de groupe, 6 caractères)
 *   /c/K7Q4RMX  devenir client d'un coach (code coach, 7 caractères)
 *
 * vercel.json réécrit ces chemins vers /api/invite?k=g&c=ABC123. WhatsApp,
 * iMessage, Telegram… lisent les balises Open Graph sans exécuter de
 * JavaScript : la page est donc rendue ici, côté serveur.
 *
 * CE QUE LA PAGE RÉVÈLE : le nom et la photo du groupe, ou le pseudo et la
 * photo du coach. Rien d'autre (ni membres, ni statistiques). C'est moins que
 * ce que le code permet déjà dans l'app (rejoindre le groupe, voir le coach
 * avant d'accepter). Un code inconnu, expiré ou déjà utilisé donne la même
 * page générique : impossible de savoir s'il a existé.
 *
 * ACCÈS À APPWRITE : aucune clé API. La fonction lit avec la session d'un
 * compte technique ordinaire (`invite-preview-bot`, aucun label, aucun
 * groupe), dans la variable d'environnement Vercel INVITE_PREVIEW_SESSION.
 * Si elle fuitait, elle ne donnerait que les droits de n'importe quel inscrit,
 * et l'app fait déjà exactement ces lectures (joinByCode, lookupInvite).
 * Session valable un an (jusqu'au 28 novembre 2027) : la renouveler avec
 * `appwrite users create-session --user-id invite-preview-bot`, ou la
 * révoquer avec `appwrite users delete-sessions`.
 *
 * Aucune dépendance, aucun build : trois appels REST au plus.
 */

const SITE = "https://tribos.evey.run";
const APPWRITE = "https://fra.cloud.appwrite.io/v1";
const PROJECT = "69e8edda0008511fbbf7";
const DATABASE = "69e8f6be002c96cfc619";
const DEFAULT_IMAGE = `${SITE}/assets/brand/og-card.png`;
const COACH_INVITE_DAYS = 7; // CoachService.inviteValidity dans l'app
const NNBSP = " "; // espace fine insécable, avant ; : ! ? et dans « »

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

/** Seules les images https sont reprises dans l'aperçu. */
const safeImage = (url) =>
  typeof url === "string" && /^https:\/\/[^\s"'<>]+$/.test(url) ? url : null;

/** Type et code d'invitation, ou `null` s'ils n'ont pas la bonne forme. */
function parseTarget(kind, rawCode) {
  if (kind !== "g" && kind !== "c") return null;
  const code = String(rawCode || "").toUpperCase();
  const length = kind === "g" ? 6 : 7;
  return new RegExp(`^[A-Z0-9]{${length}}$`).test(code) ? { kind, code } : null;
}

async function call(session, path) {
  const res = await fetch(`${APPWRITE}${path}`, {
    headers: { "X-Appwrite-Project": PROJECT, "X-Appwrite-Session": session },
    signal: AbortSignal.timeout(3000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Appwrite ${res.status}`);
  return res.json();
}

async function findOne(session, collection, field, value) {
  const q = new URLSearchParams();
  q.append("queries[]", JSON.stringify({ method: "equal", attribute: field, values: [value] }));
  q.append("queries[]", JSON.stringify({ method: "limit", values: [1] }));
  const data = await call(session, `/databases/${DATABASE}/collections/${collection}/documents?${q}`);
  return data?.documents?.[0] ?? null;
}

const getDoc = (session, collection, id) =>
  call(session, `/databases/${DATABASE}/collections/${collection}/documents/${encodeURIComponent(id)}`);

/** Ce que l'aperçu affiche, ou `null` pour la page générique. */
async function lookup(session, { kind, code }, now = Date.now()) {
  if (kind === "g") {
    const g = await findOne(session, "groups", "invite_code", code);
    if (!g) return null;
    const name = String(g.name || "").trim() || "mon groupe";
    return {
      kind,
      code,
      name,
      title: `Rejoins «${NNBSP}${name}${NNBSP}» sur Tribos`,
      description: "On se motive ensemble pour faire du sport. Ouvre le lien pour rejoindre le groupe.",
      image: safeImage(g.photo_url),
    };
  }

  const link = await findOne(session, "coach_links", "invite_code", code);
  if (!link || link.status !== "pending") return null;
  const created = Date.parse(link.created_at || "");
  const expires = created + COACH_INVITE_DAYS * 86400000;
  if (!Number.isFinite(created) || now >= expires) return null;
  let coach = null;
  try {
    coach = await getDoc(session, "users", link.coach_id);
  } catch {
    coach = null;
  }
  const name = String(coach?.username || "").trim() || "Ton coach";
  return {
    kind,
    code,
    name,
    title: `${name} veut être ton coach sur Tribos`,
    description: `Accepte l’invitation et ${name} suit ta progression semaine après semaine.`,
    image: safeImage(coach?.avatar_url),
    expires,
  };
}

const formatCode = (kind, code) => (kind === "c" ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

const STEPS = {
  g: [
    "Ouvre Tribos.",
    "Sur l’accueil, touche « Rejoindre » dans la carte « Ajouter un groupe ».",
    "Saisis le code, et te voilà dans le groupe.",
  ],
  c: [
    "Ouvre Tribos.",
    "Va dans ton profil et touche « J’ai un code coach ».",
    "Saisis le code, puis accepte l’invitation.",
  ],
};

const TESTFLIGHT_URL = "https://testflight.apple.com/join/Zx22tcmJ";

// Coquille du site, reprise à l'identique de 404.html (chemins absolus : la
// page vit sous /g/ et /c/). Le script du <head> doit rester identique octet
// pour octet à celui des autres pages (empreinte CSP dans netlify.toml).
const HEAD_SCRIPT = `    <script>
      // Runs before first paint. Three jobs:
      //  1. apply the stored theme so the other mode never flashes;
      //  2. mark the document as script-enabled, which is what gates the
      //     scroll-reveal styles;
      //  3. arm a dead-man switch. The reveal blocks start at opacity 0 and are
      //     only shown by site.js. If that file is blocked, 404s, or fails to
      //     parse, nothing would ever reveal them and the page would render
      //     blank. site.js clears this timer as soon as it runs; if it never
      //     does, the class is dropped and every block returns to full opacity.
      document.documentElement.classList.add("js");
      window.__tribosRevealFallback = setTimeout(function () {
        document.documentElement.classList.remove("js");
      }, 2500);
      try {
        var t = localStorage.getItem("tribos-theme");
        if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
      } catch (e) {}
    </script>
`;
const NAV = `    <a class="skip-link" href="#contenu">Aller au contenu</a>
    <div class="grain" aria-hidden="true"></div>
    <span data-nav-sentinel aria-hidden="true"></span>

    <header class="nav" data-nav>
      <div class="wrap nav-inner">
        <a class="brand" href="/" aria-label="Tribos, accueil">
          <img src="/assets/brand/tribos-icon-64.png" width="32" height="32" decoding="async" alt="" aria-hidden="true" />
          <span class="brand-name">Tribos</span>
        </a>

        <nav class="nav-links" aria-label="Navigation principale">
          <a href="/index.html#fonctionnement">Fonctionnement</a>
          <a href="/index.html#groupe">Le groupe</a>
          <a href="/entreprises.html">Entreprises</a>
        </nav>

        <div class="nav-actions">

          <a class="btn btn-light btn-sm" href="/index.html#installer">Installer l’app</a>

          <button
            class="menu-toggle"
            type="button"
            data-menu-toggle
            aria-expanded="false"
            aria-controls="menu-mobile"
            aria-label="Ouvrir le menu"
          >
            <svg class="icon icon-open" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><use href="/assets/icons/sprite.svg#i-list" /></svg>
            <svg class="icon icon-close" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><use href="/assets/icons/sprite.svg#i-x" /></svg>
          </button>
        </div>
      </div>
    </header>

    <div class="menu-panel" id="menu-mobile" data-menu hidden>
      <a href="/index.html#fonctionnement">Fonctionnement</a>
      <a href="/index.html#groupe">Le groupe</a>
      <a href="/entreprises.html">Entreprises</a>
      <a href="/index.html#faq">Questions fréquentes</a>
      <a class="btn btn-primary" href="/index.html#installer">Installer l’app</a>
    </div>

`;
const SCENE = `          <picture class="scene-media" data-pushin data-drift="exit">
            <source
              media="(max-width: 759px), (orientation: portrait) and (max-width: 1199px)"
              type="image/avif"
              srcset="/assets/cine/sentier-portrait-640.avif 640w, /assets/cine/sentier-portrait-960.avif 960w, /assets/cine/sentier-portrait-1280.avif 1280w, /assets/cine/sentier-portrait-1600.avif 1600w"
              sizes="100vw"
              width="1600"
              height="1707"
            />
            <source
              media="(max-width: 759px), (orientation: portrait) and (max-width: 1199px)"
              type="image/webp"
              srcset="/assets/cine/sentier-portrait-640.webp 640w, /assets/cine/sentier-portrait-960.webp 960w, /assets/cine/sentier-portrait-1280.webp 1280w, /assets/cine/sentier-portrait-1600.webp 1600w"
              sizes="100vw"
              width="1600"
              height="1707"
            />
            <source
              media="(max-width: 759px), (orientation: portrait) and (max-width: 1199px)"
              srcset="/assets/cine/sentier-portrait-640.jpg 640w, /assets/cine/sentier-portrait-960.jpg 960w"
              sizes="100vw"
              width="960"
              height="1024"
            />
            <source
              type="image/avif"
              srcset="/assets/cine/sentier-1280.avif 1280w, /assets/cine/sentier-1920.avif 1920w, /assets/cine/sentier-2560.avif 2560w, /assets/cine/sentier-3200.avif 3200w"
              sizes="100vw"
            />
            <source
              type="image/webp"
              srcset="/assets/cine/sentier-1280.webp 1280w, /assets/cine/sentier-1920.webp 1920w, /assets/cine/sentier-2560.webp 2560w, /assets/cine/sentier-3200.webp 3200w"
              sizes="100vw"
            />
            <img
              src="/assets/cine/sentier-1920.jpg"
              srcset="/assets/cine/sentier-1280.jpg 1280w, /assets/cine/sentier-1920.jpg 1920w"
              sizes="100vw"
              width="1920"
              height="1280"
              fetchpriority="high"
              decoding="async"
              alt="Le renard de Tribos, bandeau blanc et débardeur de sport, salue au bord d’un sentier de montagne au coucher du soleil"
            />
          </picture>
`;
const FOOTER = `    <footer class="footer">
      <div class="wrap">
        <div class="footer-grid">
          <div class="footer-brand">
            <a class="brand" href="/">
              <img src="/assets/brand/tribos-icon-64.png" width="32" height="32" loading="lazy" decoding="async" alt="" aria-hidden="true" />
              <span class="brand-name">Tribos</span>
            </a>
            <p>
              Tribos, l’app pour s’entraîner en groupe&#8239;: un programme commun, une
              séance par jour.
            </p>
          </div>

          <div>
            <h2 class="footer-heading">Produit</h2>
            <ul class="footer-links">
              <li><a href="/index.html#fonctionnement">Fonctionnement</a></li>
              <li><a href="/index.html#groupe">Le groupe</a></li>
              <li><a href="/index.html#faq">Questions fréquentes</a></li>
              <li><a href="/index.html#installer">Installer l’app</a></li>
            </ul>
          </div>

          <div>
            <h2 class="footer-heading">Entreprises</h2>
            <ul class="footer-links">
              <li><a href="/entreprises.html">Tribos pour les équipes</a></li>
              <li><a href="/entreprises.html#contact">Nous contacter</a></li>
            </ul>
          </div>

          <div>
            <h2 class="footer-heading">Légal</h2>
            <ul class="footer-links">
              <li><a href="/confidentialite.html">Politique de confidentialité</a></li>
              <li><a href="/conditions.html">Conditions d’utilisation</a></li>
              <li><a href="/mentions-legales.html">Mentions légales</a></li>
              <li><a href="/suppression-de-compte.html">Suppression de compte</a></li>
              <li><a href="/support.html">Support</a></li>
            </ul>
          </div>
        </div>

        <p class="footer-mark" aria-hidden="true">Tribos</p>

        <div class="footer-bottom">
          <p>© 2026 Tribos. Tous droits réservés.</p>
          <p>Bêta privée</p>
        </div>
      </div>
    </footer>

    <script src="/assets/js/site.js" defer></script>
`;

const icon = (name) =>
  `<svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><use href="/assets/icons/sprite.svg#i-${name}" /></svg>`;

function render(info, url) {
  const title = info?.title ?? "Ce lien n’est plus valable";
  const description = info?.description ?? "Le sport, mais avec tes potes. Rejoins la bêta de Tribos.";
  const image = info?.image ?? DEFAULT_IMAGE;
  const hasPhoto = Boolean(info?.image);
  const until = info?.expires
    ? new Date(info.expires).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" })
    : null;

  const eyebrow = !info ? "Invitation" : info.kind === "g" ? "Invitation à un groupe" : "Invitation coach";
  const headline = !info
    ? "Ce lien n’est plus valable"
    : info.kind === "g"
      ? `Rejoins <em class="lit">«${NNBSP}${esc(info.name)}${NNBSP}»</em> sur Tribos`
      : `<em class="lit">${esc(info.name)}</em> veut être ton coach`;
  const lede = info
    ? esc(description)
    : "Il a peut-être expiré, ou le code a déjà servi. Demande un nouveau lien à la personne qui te l’a envoyé.";

  const content = info
    ? `
          <div class="invite reveal" style="--i: 1">
            <div class="invite-body">
              <div class="invite-who">
                ${hasPhoto ? `<img class="invite-photo" src="${esc(image)}" width="56" height="56" decoding="async" alt="" />` : ""}
                <div>
                  <h2 class="h3">Ton code d’invitation</h2>
                  <p>À saisir dans l’app${until ? `, valable jusqu’au ${esc(until)}` : ""}.</p>
                </div>
              </div>

              <p class="invite-code" aria-label="Code ${esc(info.code.split("").join(" "))}">${esc(formatCode(info.kind, info.code))}</p>

              <div class="share-rack" data-share data-share-url="${esc(url)}">
                <button class="btn btn-primary" type="button" data-share-copy data-copy-value="${esc(info.code)}" data-needs-js data-burst>
                  ${icon("copy")}
                  <span data-share-label>Copier le code</span>
                </button>
              </div>
            </div>
          </div>

          <div class="next reveal" style="--i: 2">
            <h2 class="h3">Dans l’app</h2>
            <ul class="feature-list">
              ${STEPS[info.kind].map((s) => `<li>${icon("check")}<span>${esc(s)}</span></li>`).join("\n              ")}
            </ul>
          </div>

          <div class="testflight blaze blaze-deep reveal" style="--i: 3">
            <div>
              <h2 class="h3">Pas encore Tribos${NNBSP}?</h2>
              <p>
                Sur iPhone, installe TestFlight, l’app d’Apple pour les bêtas,
                puis Tribos. Reviens ensuite sur ce lien.
              </p>
            </div>
            <a class="btn btn-light" href="${TESTFLIGHT_URL}" rel="noopener">Installer la bêta iPhone</a>
          </div>

          <p class="hero-secondary reveal" style="--i: 4">
            Sur Android${NNBSP}?
            <a class="link-arrow" href="/index.html#installer">Installer l’app ${icon("arrow-right")}</a>
          </p>`
    : `
          <p class="hero-secondary reveal" style="--i: 1">
            <a class="link-arrow" href="/">Retour à l’accueil ${icon("arrow-right")}</a>
          </p>`;

  return `<!DOCTYPE html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="theme-color" content="#0D0B09" />

    <meta property="og:url" content="${esc(url)}" />
    <meta property="og:type" content="website" />
    <meta property="og:locale" content="fr_FR" />
    <meta property="og:site_name" content="Tribos" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta property="og:image" content="${esc(image)}" />
${hasPhoto ? "" : `    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
`}    <meta name="twitter:card" content="${hasPhoto ? "summary" : "summary_large_image"}" />

    <link rel="icon" href="/assets/brand/favicon-32.png" sizes="32x32" />
    <link rel="icon" href="/assets/brand/favicon-16.png" sizes="16x16" />
    <link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png" />

    <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/geist-latin.woff2" crossorigin />
    <link rel="stylesheet" href="/assets/fonts/fonts.css" />
    <link rel="stylesheet" href="/assets/css/tribos.css" />

${HEAD_SCRIPT}  </head>

  <body>
${NAV}    <main id="contenu">
      <section class="page-hero" aria-labelledby="page-title">
        <div class="scene scene-band is-top is-stacked">
${SCENE}        </div>

        <div class="wrap wrap-narrow scene-band-body">
          <div class="page-head reveal">
            <p class="eyebrow">${eyebrow}</p>
            <h1 id="page-title" class="h1" data-split>${headline}</h1>
            <p class="lede">${lede}</p>
          </div>
${content}
        </div>
      </section>
    </main>

${FOOTER}  </body>
</html>`;
}

async function handler(req, res) {
  const target = parseTarget(req.query.k, req.query.c);
  const url = target ? `${SITE}/${target.kind}/${target.code}` : SITE;
  const session = process.env.INVITE_PREVIEW_SESSION;
  let info = null;
  if (target && session) {
    try {
      info = await lookup(session, target);
    } catch (e) {
      // Panne d'Appwrite : page générique plutôt qu'une erreur dans l'aperçu.
      console.error(`invite ${target.kind}: ${e.message}`);
    }
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  // Le CDN garde la page 5 minutes : les robots d'aperçu (souvent plusieurs
  // par message) ne rappellent pas Appwrite.
  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.status(200).send(render(info, url));
}

module.exports = handler;
module.exports.parseTarget = parseTarget;
module.exports.lookup = lookup;
module.exports.render = render;
