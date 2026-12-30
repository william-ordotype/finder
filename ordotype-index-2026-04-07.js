// ---------- Config ----------
const ES_BASE_URL = "https://ordotype-finder.es.eu-west-3.aws.elastic-cloud.com/";
// Index name MUST start with `ordotype-index-20` (date): the public search key
// (SEARCH_HEADERS) can read only `ordotype-index-20*`, any other name gets a 403.
// Alias Elastic (et non un index daté) : changer d'index = un appel _aliases atomique, sans
// toucher au JS ni republier le pied de page. Son nom commence lui aussi par
// `ordotype-index-20`, sinon la clé publique est refusée (403). Il pointe sur
// ordotype-index-2026-10-22 (copie du live + champs « début de mot » de buildSearchBody).
const ES_INDEX_STAGING = "ordotype-index-2026-live";
const ES_INDEX_PRODUCTION = "ordotype-index-2026-live";

// Choose index by environment: staging (webflow) vs production
const IS_STAGING = window.location.hostname.includes("ordotype.webflow.io");
const ES_INDEX = IS_STAGING ? ES_INDEX_STAGING : ES_INDEX_PRODUCTION;

// Final Elasticsearch URL
const ES_URL = `${ES_BASE_URL}${ES_INDEX}`;

const baseUrl = window.location.origin;

// Résultats par page sur /search-result (requête Elastic et pagination).
var RESULTS_PAGE_SIZE = 20;

// Classes de la liste (search-result-body, search-result-tabs, srt-menu) : renommées au
// format Client-First dans le Designer (search-result_body, search-result_tabs,
// search-result_tabs-menu). Les sélecteurs acceptent les deux noms pendant la transition.

// -1 = aucun résultat surligné (valeur de départ, même si le champ est déjà rempli).
var currentFocus = -1;

// Numéro de la dernière recherche lancée depuis un champ : une réponse plus ancienne
// arrivée après coup est ignorée (sinon elle repeignait d'anciens résultats, ou
// rouvrait la liste sur un champ vidé).
var searchSeq = 0;

// Page de résultats, requête encodée : « & », « # », « % » ne coupent plus la
// recherche (« HTA & grossesse » arrivait en « HTA »).
function searchResultUrl(query) {
  return `${baseUrl}/search-result?query=${encodeURIComponent(query)}&page=1`;
}

// Les champs de recherche (#search-bar-main, #search-bar-nav) sont de vrais
// formulaires Webflow sans bouton d'envoi : toute touche Entrée que le moteur
// n'intercepte pas (champ non branché, saisie en cours de composition sur un
// clavier de téléphone, moteur qui n'a pas fini de démarrer) envoyait le
// formulaire à Webflow au lieu de chercher, et Webflow masquait le champ. Tout envoi
// d'un de ces formulaires devient une recherche. Écouté en capture sur document,
// avant le gestionnaire de Webflow ; posé en tête de fichier, avant tout ce qui
// peut échouer au démarrage (stockage refusé).
document.addEventListener("submit", (e) => {
  const form = e.target;
  const field = form && form.querySelector && form.querySelector("#search-bar-main, #search-bar-nav");
  if (!field) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const query = field.value.trim();
  if (query) window.location.href = searchResultUrl(query);
}, true);

// Blocklist: queries with no matching fiche — return empty results
// instead of misleading fuzzy matches. Remove a term when its fiche is created.
// See: https://www.notion.so/ordotype/32f30a1b750f81a0ab35fdcdc6b4a910
// NOTE: matching is exact on the normalized query, so a blocked WORD does not block
// its prefixes: each prefix that would otherwise fall through to a junk fuzzy match
// needs its own entry (see "hypon" and "pied mai" below).
var BLOCKED_QUERIES = new Set([
  "lupus", "hyponatremie", "tuberculose", "tdah", "gingivite",
  "meningite", "cushing", "pericardite", "horton", "souffle",
  "pied main", "pied-main", "pied main bouche", "pied-main-bouche", "pied-main bouche", "syndrome pied main bouche", "syndrome pied-main-bouche",
  // "pied mai" (20.6k searches) is the one unblocked prefix of "pied main bouche" that
  // still returned a wrong fiche (Dermatophytose ungueale). Shorter prefixes "pied m" /
  // "pied ma" are left unblocked on purpose: negligible volume, and they are plausible
  // prefixes of "pied mycose", for which Dermatophytose ungueale is a good answer.
  "pied mai", "pied-mai",
  // "hypon" (10.3k searches, 9.3% no-click) fuzzy-matched Hyperthyroidie (hypon~hyper).
  // The hyponatremie fiche exists but is kept out of the Finder (owner's decision,
  // 2026-10-20): remove this whole chain the day it is added.
  "hypon",
  "anti",
  // 2026-10-22: prefixes of the blocked terms above that still showed an unrelated fiche
  // (fuzzy hit or slug suggestion) although 85-99% of the people typing them go on to the
  // blocked word. Same rule as "hypon": block the prefix, not only the word.
  "hypona", "hyponat", "hyponatr",   // hyponatremie (showed Hypocalcemie / Hypokaliemie)
  "lupu",                            // lupus (Lucite, Leucorrhees)
  "tube", "tuber",                   // tuberculose (Thrombopenie, NCB)
  "cush",                            // cushing (Cassure staturo-ponderale)
  "peric", "perica",                 // pericardite (Douleurs de fesse)
  "hort", "horto",                   // horton (Hypothyroidie)
  "souf", "souff",                   // souffle (Implant contraceptif)
  "hyperac", "hyperact", "hyperactivite"  // hyperactivite = TDAH, blocked (Hyperthyroidie, Enuresie)
]);

function normalizeForBlocklist(q) {
  return q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

// 30/10 : d\u00e9buts de phrase bloqu\u00e9s, pour les maladies sans fiche dans le Finder. D\u00e8s qu'une
// requ\u00eate normalis\u00e9e commence par l'un d'eux, rien n'est affich\u00e9 : chaque pr\u00e9fixe tap\u00e9 et chaque
// faute qui suit montraient une fiche fausse (\u00ab maladie de horton \u00bb : Dupuytren, \u00ab syndrome de
// cushing \u00bb : De Quervain, \u00ab syndrome occlusif \u00bb : syndrome rotulien...). Les mots seuls restent
// dans BLOCKED_QUERIES. Occlusion et confusion : fiches en attente de validation, retirer ces
// entr\u00e9es le jour o\u00f9 elles entrent dans le Finder. Pas \u00ab syndrome de stress \u00bb seul : le syndrome
// de stress tibial m\u00e9dial a sa fiche (p\u00e9riostite tibiale).
var BLOCKED_PREFIXES = [
  "maladie de hor", "maladie d'hor", "maladie d\u2019hor",                  // Horton
  "syndrome de cush", "syndrome cush", "maladie de cush",                  // Cushing
  "syndrome pied main", "syndrome pieds main", "syndrome du pied main",    // pied-main-bouche
  "syndrome pied-main", "syndrome pieds-mains",
  "syndrome occlu",                                                         // occlusion (fiche en attente)
  "syndrome confu",                                                         // confusion (fiche en attente)
  "syndrome infl",                                                          // syndrome inflammatoire
  "syndrome de stress post", "syndrome stress post", "etat de stress post", // stress post-traumatique
  "syndrome post tr", "syndrome post-tr"
];

function isBlockedQuery(q) {
  var key = normalizeForBlocklist(q);
  if (BLOCKED_QUERIES.has(key)) return true;
  for (var i = 0; i < BLOCKED_PREFIXES.length; i++) {
    if (key.indexOf(BLOCKED_PREFIXES[i]) === 0) return true;
  }
  return false;
}

// Pinned #1 for a few ultra-short, ambiguous high-traffic prefixes where the most
// common condition is the near-certain intent. Under the compressed (sqrt) Importance
// model a rarer same-prefix fiche can edge ahead (e.g. "Hype" -> Hyperthyro\u00efdie instead
// of the far more common Hypertension); pin the canonical fiche (by slug) to #1 for
// these exact normalized queries. No-op when that fiche is already #1.
// Une valeur peut être une liste : la première fiche présente dans les résultats passe en
// tête (ex. la fiche d'orientation sans filtre, sa jumelle sous le filtre médecine générale).
var PINNED_FIRST = {
  "h": "hta",      // Hypertension art\u00e9rielle
  "hy": "hta",
  "hyp": "hta",
  "hype": "hta",
  // 2026-10-22 intent audit: prefixes where the fiche most users go on to sits at #2
  // behind a higher-Importance fiche that Alias/Boost could not overtake.
  "coli": "colique-nephretique",          // 91% go on to "colique" (was Diarrhee aigue)
  "pruri": "prurit",                      // 97% prurit (was Urticaire chronique)
  "epis": "epistaxis",                    // 78% epistaxis (was Episode depressif)
  "gastrit": "gastrite",                  // was Ulcere gastro-duodenal
  "appe": "suspicion-dappendicite",       // appendicite (was Fievre sans point d'appel)
  "rhiz": "arthrose-digitale-orientation",  // rhizarthrose (was Pseudopolyarthrite rhizomelique)
  "mater": "prescription-de-materiel-medical",  // materiel (was Grossesse)
  "suivi": "grossesse-a-bas-risque-examens-systematiques",  // suivi de grossesse >> bariatrique
  // 22/10, revue de la requête « début de mot » (buildSearchBody) : préfixes où elle changeait
  // la 1re fiche à tort, d'après ce que les médecins tapent ensuite, leurs clics et une relecture
  // médicale. Presque tous remettent la réponse d'avant ; les autres suivent la relecture
  // (stérilet, abcès superficiel, constipation, leucorrhées).
  "resp": "dyspnee-sans-signe-dorientation", "respi": "dyspnee-sans-signe-dorientation", "respir": "dyspnee-sans-signe-dorientation", "respira": "dyspnee-sans-signe-dorientation", "respirat": "dyspnee-sans-signe-dorientation", "respiratoi": "dyspnee-sans-signe-dorientation",
  "respiratoir": "dyspnee-sans-signe-dorientation", "respiratoire": "dyspnee-sans-signe-dorientation",
  "anxiet": "troubles-anxieux", "anxiete": "troubles-anxieux", "cr": "troubles-anxieux", "trou": "troubles-anxieux", "troub": "troubles-anxieux", "troubl": "troubles-anxieux",
  "tens": "hta", "tensi": "hta", "tensio": "hta", "tension": "hta", "tensionn": "hta",
  "chole\"": "dyslipidemie", "st": "dyslipidemie", "stat": "dyslipidemie", "stati": "dyslipidemie",
  "somm": "troubles-sommeil", "somme": "troubles-sommeil", "sommei": "troubles-sommeil", "sommeil": "troubles-sommeil",
  "ster": "contraception-par-dispositif-intra-uterin-diu-gynecologie", "steri": "contraception-par-dispositif-intra-uterin-diu-gynecologie", "steril": "contraception-par-dispositif-intra-uterin-diu-gynecologie",
  "epaue": "douleur-de-l-epaule", "epauk": "douleur-de-l-epaule", "tendi": "douleur-de-l-epaule",
  "lombag": "lombalgies-orientation", "lombairer": "lombalgies-orientation", "travail": "lombalgies-orientation",
  "meta": "metatarsalgies-orientation-diagnostique", "metat": "metatarsalgies-orientation-diagnostique", "metata": "metatarsalgies-orientation-diagnostique",
  "vertg": "vertiges", "vertgi": "vertiges", "vertiges": "vertiges",
  "langue": "candidose", "mucose": "candidose",
  "pillu": "contraception-par-pilule-oestroprogestative-gynecologie", "pillul": "contraception-par-pilule-oestroprogestative-gynecologie",
  "eczeam": "dermatite-atopique", "exzema": "dermatite-atopique",
  "dermi": "dermatite-seborrheique", "dermit": "dermatite-seborrheique",
  "infectionurinaire femme": "infections-urinaires", "iu masculin": "infections-urinaires",
  "psoa": "psoriasis", "psora": "psoriasis",
  "attelle": "syndrome-du-canal-carpien", "ca": "syndrome-du-canal-carpien",
  "q": "tenosynovite-de-de-quervain", "qu": "tenosynovite-de-de-quervain",
  "abces": "abces-superficiel",
  "acco": "acouphenes",
  "ad": "adenopathie",
  "angie": "angine-2",
  "bili": "anomalie-du-bilan-hepatique",
  "surrenale": "asthenie",
  "band": "bandelette-urinaire",
  "collyre": "conjonctivite",
  "transit": "constipation",
  "nou": "dermatite-atopique-du-nourrisson",
  "dysmenorrhee": "dysmenorrhee",
  "ten": "epicondylite",
  "dema": "gale",
  "suiv": "grossesse-a-bas-risque-examens-systematiques",
  "hypery": "hyperthyroidie",
  "thyr": "hypothyroidie",
  "doxy": "infections-sexuellement-transmissibles-ist-mst",
  "vagins": "leucorrhees",
  "sa": "lithiases-salivaires",
  "lombai": "lombalgies",
  "fond": "migraines",
  "mo": "mononucleose-infectieuse",
  "ungueal": "onychomycose",
  "perforation": "otite-moyenne-aigue-de-lenfant",
  "sere": "otite-seromuqueuse",
  "gi": "primo-infection-herpetique",
  "rose": "pytiriasis-rose-de-gilbert",
  "pieds": "soins-pied-diabetique",
  "cou": "suites-de-couches",
  "hemostase": "syndromes-hemorragiques",
  "cra": "urgences-documents-utiles",
  "dosage": "vitamine-d",
  // 30/10, première mesure après la mise en ligne du 23/10 : préfixes où la 1re fiche avait
  // changé alors que les médecins cliquaient une autre fiche de la liste (clics par position).
  "thyroi": "hypothyroidie", "thyroid": "hypothyroidie",
  "hp": "h-pylori", "hpv": "depistage-cancer-du-col-de-luterus",
  "stomatite": "candidose",
  "fol": "carence-en-vitamine-b9",
  "tend": "douleur-de-l-epaule", "tendin": "douleur-de-l-epaule",
  "tendino": "tendinopathie-de-la-coiffe-des-rotateurs-orientation",
  // La fiche prostatite n'est pas encore dans le Finder : à revoir le jour où elle y entre.
  "prostat": "infections-urinaires", "prostati": "infections-urinaires",
  "ferr": "hyperferritinemie", "ferri": "hyperferritinemie", "ferriti": "hyperferritinemie", "ferritine": "hyperferritinemie",
  "steatose": "anomalie-du-bilan-hepatique",
  "c": ["conjonctivite", "syndrome-du-canal-carpien"],
  "osteoporose": ["osteoporose-orientation", "osteoporose"],
  // 16/11, cycle « Mise à jour Elastic Search » : la fiche que cliquent les médecins qui tapent
  // exactement ce mot était 2e ou plus bas (clics GA4 du 13/10 au 15/11, cliquée / 1re d'avant).
  "balanite": "balano-posthite",          // 429 / 34 (Candidose)
  "insu": "insuffisance-renale",          // 128 / 5 (Diabète de type 2)
  "vers": "oxyurose",                     // 45 / 7 (Pityriasis versicolor)
  "sibo": "diarrhee-chronique",           // 20 / 1 (Suivi après chirurgie bariatrique)
  "crise d'asthme": "asthme",             // 14 clics ; 1re = Pathologie hémorroïdaire (« crise »)
  "hyperl": "hyperlymphocytose",          // 23 / 4 (Dyslipidémie)
  "hyperthr": "hyperthyroidie",           // 23 / 0 (HTA et grossesse)
  "souk": "syndrome-des-ovaires-polykystiques",  // 30 / 1, correction automatique de « sopk »
  "abce": "abces-superficiel",            // 138 / 83 (Abcès dentaire), comme « abces »
  // 07/12 : débuts de mot dont la 1re fiche n'est pas celle que cliquent les médecins, avec ou
  // sans accent (la clé est sans accent, elle couvre « règle », « vésicule »...).
  "regl": "menorragies-metrorragies", "regle": "menorragies-metrorragies",
  "antide": "episode-depressif-caracterise",
  "vesi": "lithiase-biliaire", "vesic": "lithiase-biliaire", "vesicu": "lithiase-biliaire",
  "vesicul": "lithiase-biliaire", "vesicule": "lithiase-biliaire",
  "prelevement": "mycose-vaginale",
  "calcemie": "hypocalcemie",
  "ther": "therapies-ciblees",
  // 08/12 : le texte clinique est cherché sans accents ; sur ces recherches, la fiche que
  // cliquent les médecins passait 2e.
  "econazole": "candidose",
  "venlafaxine": "episode-depressif-caracterise",
  "acide f": "carence-en-vitamine-b9",
};

// Handle click outside of search results
document.addEventListener("click", ({ target }) => {
  // Un clic dans le champ actif ne ferme pas la liste : sans nouveau focus, rien ne
  // la rouvrait avant la frappe suivante. Champ = toute sa zone (zone grise et loupe
  // du panneau mobile, formulaire de la barre), sauf les boutons d'effacement.
  if (searchBar) {
    var zone = searchBar.closest(".search-panel_field, .ot-search-field") || searchBar.form || searchBar;
    if (zone.contains(target) && !(target.closest && target.closest("button, [type='reset']"))) return;
  }
  const searchResults = document.getElementById("search-results");
  if (searchResults && !searchResults.contains(target)) {
    searchResults.remove();
  }
});

const searchBarNav = document.getElementById("search-bar-nav");
const searchBarMain = document.getElementById("search-bar-main");
let searchBar;
if (window.location.pathname.includes("search-result") && window.innerWidth > 767) {
  searchBar = searchBarNav;
} else {
  searchBar = searchBarMain || searchBarNav;
}

var lastActiveTab = 'Tab 1';
//var activeFilter = getItemWithExpiration('filterTemp') || "";
const planIds = ['pln_compte-praticien-offre-speciale-500-premiers--893z0o60', 'pln_praticien-belgique-2p70qka'];
var memberData;
try {
  memberData = JSON.parse(localStorage.getItem('_ms-mem') || '{}') || {};
} catch (e) {
  memberData = {};
}
// Syntaxe ES2019 seulement dans ce fichier (pas de « ?. » ni de « ?? ») : navigateurs
// anciens. Vérifié par check-parse-floor.sh.
const activePlanIds = (memberData.planConnections || []).filter(item => item.status === "ACTIVE" || item.status == "REQUIRES_PAYMENT").map(item => item.planId);
let activeFilter = (getItemWithExpiration('filterTemp'))
    || (
      ((activePlanIds.length === 1 && planIds.includes(activePlanIds[0]))
      || (activePlanIds.length === 2
          && activePlanIds.includes("pln_brique-past-due-os1c808ai")
          && activePlanIds.some(id => planIds.includes(id)))
      )
      ? "medecine-generale"
      : ""
    );

// Adaptive debounce: instant for short queries (1-2 chars) so single-letter
// browsing feels live; small delay for longer queries to coalesce fast typing.
let searchDebounceTimer;
if (searchBar) searchBar.addEventListener("input", (event) => {
  clearTimeout(searchDebounceTimer);
  const len = searchBar.value.trim().length;
  const delay = len <= 2 ? 0 : 150;
  searchDebounceTimer = setTimeout(() => inputEvent(searchBar, event), delay);
});

// ---- Deferred, de-duplicated search-analytics logging ----
// `updateQueryCount` is pure telemetry (one POST _update to the search-queries ES
// index). It used to fire on EVERY keystroke, producing an N+1 burst per search
// (e.g. "diab", "diabe", "diabet", "diabete") that polluted query counts and
// competed with the result fetch on the same ES host. We never touch the result
// render path; instead we log the FINAL settled query once, ~1s after the user
// stops typing — so the first result still appears instantly.
var loggedQueries = new Set();   // keys (queryKey) already counted this page-load
var analyticsTimer;
var pendingQueryLog = null;      // { query, results }
var CARRIED_QUERY_KEY = "ot_pending_query_log";
// Minimal JSON transport. Returns { data }, the shape every call site here
// already expects, and throws on a non-2xx status so the existing catch blocks
// behave exactly as before. The thrown message carries no URL: the search URL
// holds the visitor's own query.
async function fetchJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error("HTTP " + res.status + " " + res.statusText);
  return { data: await res.json() };
}

// Public by design (it ships to every browser): read-only key limited to the
// Finder indexes, whose names must start with `ordotype-index-20`.
const SEARCH_HEADERS = {
  "Content-Type": "application/json",
  Authorization:
    "ApiKey S1p5d0c2RUJ6bmczS0FNZFFuZE06SGY5bVZsRGdTby13QWR5Q2VINzVzZw==",
};

var MAX_CARRIED = 25;            // cap stored batch (defensive: writes failing across many navs)

// Dedup on the bare query string: `count` must increment EXACTLY once per query
// per page-load (it feeds Finder Importance), and updateQueryCount bumps `count`
// whether or not the query had results. Trade-off: a query first seen with no
// results then later returning results in the SAME load keeps its first-seen
// noResults flag — a rare, minor analytics-accuracy edge we accept rather than
// risk double-counting `count` with a state-aware key.

function scheduleQueryLog(query, results) {
  pendingQueryLog = { query: query, results: results };
  clearTimeout(analyticsTimer);
  analyticsTimer = setTimeout(flushQueryLog, 1000);
}

function flushQueryLog() {
  var job = pendingQueryLog;
  pendingQueryLog = null;
  if (!job || loggedQueries.has(queryKey(job.query))) return;
  loggedQueries.add(queryKey(job.query));
  // Fire directly (not via requestIdleCallback): it's async network, doesn't
  // block render, and the 1s debounce already keeps it clear of the active
  // result fetch. Deferring further only widens the window where a navigation
  // could drop the count.
  updateQueryCount(job.query, job.results, true);
}

// A search the user commits to — clicks a result, hits back, closes the tab —
// navigates away before the 1s timer fires, and the async SHA-1 + POST can't
// complete during unload. So on hide we persist the pending query and count it
// on the next page load (or bfcache restore), when the page is alive again.
// Entries are stored as an ARRAY so a still-unreplayed carry from an earlier
// load is never clobbered. `pagehide` covers same-tab result clicks
// (window.location.href); `visibilitychange` covers mobile Safari, which fires
// pagehide/unload unreliably.
function carryPendingToNextLoad() {
  if (!pendingQueryLog || loggedQueries.has(queryKey(pendingQueryLog.query))) return;
  var entry = pendingQueryLog;
  try {
    var existing = getItemWithExpiration(CARRIED_QUERY_KEY);
    var batch = Array.isArray(existing) ? existing : (existing ? [existing] : []);
    if (!batch.some(function (e) { return e && queryKey(e.query) === queryKey(entry.query); })) batch.push(entry);
    if (batch.length > MAX_CARRIED) batch = batch.slice(-MAX_CARRIED);
    setItemWithExpiration(CARRIED_QUERY_KEY, batch, 24);
    // Only after the persist SUCCEEDS: mark logged + clear pending. If setItem
    // throws (private mode / quota), leave both intact so the 1s flush timer can
    // still count it on this live page.
    loggedQueries.add(queryKey(entry.query));
    pendingQueryLog = null;
  } catch (e) { /* storage full / private mode — best-effort */ }
}
window.addEventListener("pagehide", carryPendingToNextLoad);
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "hidden") carryPendingToNextLoad();
});

// Replay queries carried from a previous page (see carryPendingToNextLoad).
// Claim them against in-page dedup immediately, so a concurrent re-search of the
// same query cannot double-count.
function replayCarriedQueryLog() {
  var carried = getItemWithExpiration(CARRIED_QUERY_KEY);
  if (!carried) return;
  var batch = (Array.isArray(carried) ? carried : [carried]).filter(function (e) { return e && e.query; });
  if (!batch.length) { removeStored(CARRIED_QUERY_KEY); return; }
  batch.forEach(function (e) { loggedQueries.add(queryKey(e.query)); });
  removeStored(CARRIED_QUERY_KEY);
  batch.forEach(function (e) { updateQueryCount(e.query, e.results, true); });
}
replayCarriedQueryLog();
window.addEventListener("pageshow", function (e) {
  if (e.persisted) replayCarriedQueryLog();   // bfcache restore: module didn't re-init
});

// dataLayer créé s'il manque (GTM bloqué avant son extrait) : un push qui lève
// arrêterait l'affichage ou le clic qui le suit.
function pushDataLayer(evt) {
  (window.dataLayer = window.dataLayer || []).push(evt);
}

function handleSendResultsToGA(element, query, resultCount) {
   pushDataLayer({ event: "show_search_results", element, query: query || "", result_count: resultCount == null ? 0 : resultCount });
}

function handleSendClickResultToGA(element, query, slug, position) {
  pushDataLayer({ event: "click_search_results", element, query: query || "", clicked_slug: slug || "", position: position == null ? 0 : position });
}

// Valeur posée par la page et pas encore retouchée : la requête de /search-result
// reprise de l'adresse (attribut data-prefill, retiré à la première frappe). Ce n'est
// pas une nouvelle recherche : ni comptée, ni envoyée à GA au focus ou à la sortie du
// champ. Pas defaultValue : le bouton « Effacer » est un type="reset", qui remettrait
// alors la requête au lieu de vider le champ.
function isPrefilled(input) {
  return !!input && input.value !== "" && input.getAttribute("data-prefill") === input.value;
}

var noClickLogged = new Set();   // noClick compté une fois par requête et par page
if (searchBar) searchBar.addEventListener('blur', () => {
   var query = searchBar.value.trim()
   if (isPrefilled(searchBar)) return;

   setTimeout(function() {
      if (query.length > 0) {
        if (!noClickLogged.has(queryKey(query))) {
          noClickLogged.add(queryKey(query));
          updateQueryCount(query, true, false);
        }
        pushDataLayer({ event: "search_used", element: searchBar.id, query: query });
      }
  }, 2000)
});

async function clickEvent(activeFilter) {
  if (!searchBar) return;
  let query = searchBar.value.trim();
  var seq = ++searchSeq;

  const { results, fromSuggest, failed } = await search(query, activeFilter);
  // Dépassée par une recherche plus récente, ou par une frappe encore dans son délai.
  if (seq !== searchSeq || searchBar.value.trim() !== query) return;

  // La liste a pu être fermée pendant la recherche.
  const searchResults = document.getElementById("search-results");
  if (!searchResults) return;

  if (results.length === 0) {
    displayEmptyDropdown(searchBar, query, failed);
    return true;
  }

  // Avec la nouvelle signature
  displayResults(results, searchBar, fromSuggest);
}

async function inputEvent(input, e) {
  currentFocus = -1;

  const query = input.value.trim();
  const inputType = e && e.inputType; // may be undefined

  // No query: clear results and bail
  if (!query) {
    searchSeq++;
    var open = document.querySelector("#search-results");
    if (open) open.remove();
    return false;
  }

  let results = [];
  let fromSuggest = false;
  let failed = false;
  var seq = ++searchSeq;

  try {
    const r = await search(query, activeFilter);
    results = r.results || [];
    fromSuggest = !!r.fromSuggest;
    failed = !!r.failed;
  } catch (err) {
    failed = true;
    console.error("search() failed:", err);
  }

  if (input.value.trim() !== query) return false;
  // Même texte relancé au focus ou par un filtre : compter la frappe une seule fois
  // avant le rendu, sans assimiler une panne à une recherche sans résultat.
  if (!failed && inputType !== "deleteContentBackward" && query.length > 3) {
    scheduleQueryLog(query, results.length > 0);
  }
  if (seq !== searchSeq) return false;

  if (results.length === 0) {
    if (isBlockedQuery(query)) displayEmptyDropdown(input, query, failed);
    else scheduleEmptyDropdown(input, query, failed, seq);
    return true;
  }

  handleSendResultsToGA(input.id, query, results.length);
  displayResults(results, input, fromSuggest);
  return true;
}

// Au milieu d'un mot, une réponse vide ne dit rien de la suite (« fibrill » ne donne rien,
// « fibrillation » donne des fiches) : le message attend une pause dans la frappe. Les
// flèches et Entrée l'affichent tout de suite, voir keyDownEvent.
var EMPTY_MESSAGE_DELAY = 600;
var showPendingEmpty = null;
function scheduleEmptyDropdown(input, query, failed, seq) {
  const open = document.getElementById("search-results");
  const show = function () {
    if (showPendingEmpty !== show) return;
    showPendingEmpty = null;
    if (seq !== searchSeq || input.value.trim() !== query) return;
    // Liste fermée pendant l'attente : ne pas la rouvrir.
    if (document.getElementById("search-results") !== open) return;
    displayEmptyDropdown(input, query, failed);
  };
  showPendingEmpty = show;
  setTimeout(show, EMPTY_MESSAGE_DELAY);
}

// Message d'une recherche en échec, dans la liste et sur /search-result. Classes du style guide.
var FAILURE_STEPS = [
  "Rechargez la page.",
  "Si vous avez un bloqueur de publicité, désactivez-le pour ordotype.fr.",
  "Essayez sur un autre appareil, par exemple votre téléphone en 4G.",
];
var lastFailure = "";   // dernière erreur de search(), pour l'e-mail

function failureMailto() {
  // Jamais le texte recherché.
  var body = [
    "Bonjour,",
    "",
    "La recherche ne fonctionne pas sur Ordotype.",
    "",
    "Où êtes-vous (cabinet, hôpital, domicile) ? ",
    "Avez-vous un bloqueur de publicité ? ",
    "",
    "Informations pour nous aider :",
    "Erreur : " + (lastFailure || "inconnue"),
    "Page : " + window.location.pathname,
    "Date : " + new Date().toLocaleString("fr-FR"),
    "Navigateur : " + navigator.userAgent,
  ].join("\r\n");
  return "mailto:support@ordotype.fr?subject=" + encodeURIComponent("Recherche indisponible sur Ordotype") +
    "&body=" + encodeURIComponent(body);
}

function failureNotice() {
  var add = function (parent, tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    parent.appendChild(el);
    return el;
  };
  var addLink = function (href, text) {
    var row = add(notice, "div");
    row.style.marginTop = "12px";
    add(row, "a", "text-style-link text-size-small", text).href = href;
  };
  var notice = document.createElement("div");
  notice.setAttribute("data-search-failed", "");
  add(notice, "div", "text-size-regular text-weight-semibold", "La recherche est indisponible");
  var steps = add(notice, "ol", "text-color-base-600 text-size-regular");
  steps.style.cssText = "margin: 8px 0 0; padding-left: 20px;";
  FAILURE_STEPS.forEach(function (step) { add(steps, "li", "", step); });
  addLink("/pathologies", "Parcourir toutes les pathologies");
  addLink(failureMailto(), "Le problème persiste ? Écrivez-nous à support@ordotype.fr");
  return notice;
}

// Seule la réponse à jour remplace les fiches du préfixe. Garder les onglets
// permet de changer de module, sans laisser de lien sélectionnable avec Entrée.
function displayEmptyDropdown(input, query, failed) {
  currentFocus = -1;
  const existing = document.getElementById("search-results");
  const message = `Pas de résultats pour "${query}". Vérifiez l'orthographe de votre recherche`;
  const filter = existing && existing.querySelector("#filter");
  const body = filter && filter.querySelector(
    'div[data-w-tab="Tab 1"] div.search-result-body, div[data-w-tab="Tab 1"] div.search-result_body'
  );
  if (!body || isBlockedQuery(query)) {
    if (existing) existing.remove();

    const searchResults = document.createElement("div");
    searchResults.id = "search-results";

    const inputRect = input.getBoundingClientRect();
    const mainFrame = mainFieldFrame(input);
    var v1Main = !!searchRowModel() && isMainInput(input);
    if (v1Main) {
      searchResults.style.cssText = LIST_FRAME_V1;
    } else if (window.matchMedia("(min-width: 480px)").matches) {
      searchResults.style.cssText = "box-shadow: 0 0 0 1px rgb(35 38 59 / 10%), 0 6px 16px -4px rgb(35 38 59 / 15%); border-radius: 4px; padding: 16px; background: #fff;";
      if (input.id === "search-bar-nav") {
        placeNavList(searchResults, inputRect);
      } else {
        searchResults.style.width = `${inputRect.width}px`;
        searchResults.style.left = `${inputRect.left}px`;
      }
    } else if (mainFrame) {
      searchResults.style.cssText = MAIN_LIST_FRAME + " padding: 16px; background: #fff;";
    } else {
      searchResults.style.cssText = "width: calc(100% - 1rem); margin-left: .5rem; margin-right: .5rem; padding: 16px; background: #fff;";
    }
    var isMain = input.id === "search-bar-main" || input.id === "search-bar-hp";
    searchResults.style.position = isMain ? "absolute" : "fixed";
    searchResults.style.top = isMain ? `${inputRect.bottom + window.pageYOffset + 5}px` : `${inputRect.bottom + 5}px`;
    searchResults.style.zIndex = isMain ? "9999" : "10000";
    if (mainFrame) placeUnderMainField(searchResults, mainFrame);
    if (v1Main) placeUnderSearchForm(searchResults, input);

    // textContent, jamais innerHTML : la requête est du texte tapé, pas du HTML.
    if (failed) searchResults.appendChild(failureNotice());
    else searchResults.textContent = message;
    document.body.appendChild(searchResults);
    return;
  }

  body.textContent = "";
  const msg = document.createElement("div");
  if (failed) msg.appendChild(failureNotice());
  else msg.textContent = activeFilter ? `Pas de résultats pour "${query}", dans ce module.` : message;
  if (mainFieldFrame(input) || searchRowModel()) msg.style.padding = "12px";
  body.appendChild(msg);
}

// ---------- Première lettre sans attente ----------
// Dès que le champ est actif, deux demandes partent vers le serveur de recherche :
// 1) une recherche vide, à l'adresse exacte des recherches : la connexion et l'autorisation
//    CORS (preflight) sont prêtes avant la frappe. Une vraie requête et pas <link
//    rel="preconnect"> : Safari ne réutilise pas la connexion ouverte par la balise ;
// 2) les réponses des premières lettres, par la requête même de la frappe : l'ordre affiché
//    est donc celui du serveur. Elles restent dans le navigateur, et la première lettre
//    s'affiche sans réseau. Les plus tapées d'abord, par petits groupes : envoyées d'un coup
//    (45 Ko), elles retardaient de 0,25 s en 4G lente la recherche tapée pendant l'envoi.
//    Absentes (0,8 % des recherches) : k, z, j, q, x, y, w.
// La recherche n'en dépend pas : un échec est ignoré, la frappe interroge le serveur.
var FIRST_LETTERS = ["cdhpa", "msvet", "igolb", "rfnu"];
var FIRST_LETTERS_KEY = "ot_first_letters";
var FIRST_LETTERS_REFRESH = 6 * 60 * 60 * 1000;   // redemandées au focus après 6 h
var FIRST_LETTERS_KEEP_HOURS = 7 * 24;            // jamais affichées au-delà
var firstLetters = null;          // { filter, at, lists: { a: [fiches], ... }, loading }
var lastServerContact = 0;
var lastRequest = null;           // dernière demande envoyée (connexion ou recherche tapée)

function openSearchConnection() {
  if (Date.now() - lastServerContact < 30000) return;
  lastServerContact = Date.now();
  lastRequest = fetch(`${ES_URL}/_search`, {
    method: "POST",
    headers: SEARCH_HEADERS,
    body: JSON.stringify({ size: 0, query: { match_none: {} } }),
  }).catch(function () { /* la frappe ouvrira la connexion */ });
}

async function loadFirstLetters() {
  var filter = activeFilter || "";
  if (!firstLetters || firstLetters.filter !== filter) {
    var saved = getItemWithExpiration(FIRST_LETTERS_KEY);
    if (saved && saved.filter === filter && saved.lists) firstLetters = saved;
  }
  var known = firstLetters && firstLetters.filter === filter ? firstLetters : null;
  if (known && (known.loading || Date.now() - known.at < FIRST_LETTERS_REFRESH)) return;
  // Servent dès l'arrivée de leur groupe ; at: 0 = à redemander tant que tout n'est pas là.
  var mine = { filter: filter, at: 0, lists: known ? known.lists : {}, loading: true };
  firstLetters = mine;
  try {
    for (const group of FIRST_LETTERS) {
      // Une recherche tapée entre-temps passe devant.
      await Promise.resolve(lastRequest).catch(function () { /* traité par search() */ });
      if (firstLetters !== mine) return;   // filtre changé : ce chargement s'arrête
      // responses.status : sans lui, filter_path retirerait les réponses vides de la liste et
      // décalerait les lettres suivantes.
      const response = await fetchJson(`${ES_URL}/_msearch?filter_path=responses.status,responses.hits.hits._source`, {
        method: "POST",
        headers: SEARCH_HEADERS,
        priority: "low",
        body: group.split("").map(function (letter) {
          var body = buildSearchBody(letter, filter);
          delete body.suggest;   // lettre sans fiche : la frappe interroge le serveur
          return "{}\n" + JSON.stringify(body) + "\n";
        }).join(""),
      });
      // Serveur saturé : rien n'est gardé, les lettres seront redemandées au prochain focus.
      var replies = response.data.responses;
      if (replies.some(function (r) { return r.status !== 200; })) throw new Error("HTTP partiel");
      replies.forEach(function (r, i) { mine.lists[group[i]] = ((r.hits && r.hits.hits) || []).map(toResult); });
    }
    if (firstLetters !== mine) return;
    mine.at = Date.now();
    setItemWithExpiration(FIRST_LETTERS_KEY, { filter: filter, at: mine.at, lists: mine.lists }, FIRST_LETTERS_KEEP_HOURS);
  } catch (e) { /* réseau ou stockage : la frappe interroge le serveur */ }
  mine.loading = false;
}

// Fiches prêtes pour cette lettre et ce filtre, ou null.
function readyFirstLetter(query, filter) {
  if (query.length !== 1 || !firstLetters || firstLetters.filter !== (filter || "")) return null;
  var list = firstLetters.lists[query.toLowerCase()];
  return list && list.length ? list.slice() : null;
}

function prepareSearch() {
  openSearchConnection();
  // /search-result affiche ses propres pages de résultats (20 fiches, total) : sans usage.
  if (!window.location.pathname.includes("search-result")) loadFirstLetters();
}
if (searchBar) {
  searchBar.addEventListener("focus", prepareSearch);
  // Champ déjà actif avant l'arrivée de ce script.
  if (document.activeElement === searchBar) prepareSearch();
}

if (searchBar) searchBar.addEventListener("focus", async (e) => {
  const isMobile = window.innerWidth < 767;

  var target = e && e.target;
  const container =
    (target && target.closest && target.closest("#search-component, .search-component")) ||
    document.getElementById("search-component");

  if (isMobile && container) {
    container.style.scrollMarginTop = "80px";

    const isIOS = /iP(hone|od|ad)/i.test(navigator.userAgent);
    const isSafari = /^(?!.*(chrome|android)).*safari/i.test(navigator.userAgent);

    const doScroll = () => {
      container.scrollIntoView({ behavior: "smooth", block: "start" });
      if (isSafari || isIOS) {
        window.scrollBy(0, 100);
      }
    };

    if (isSafari || isIOS) {
      setTimeout(doScroll, 100);
    } else {
      doScroll();
    }
  }

  const input = target || searchBar;
  const query = ((input && input.value) || "").trim();
  if (!query || isPrefilled(input)) return;

  var seq = ++searchSeq;
  const { results, fromSuggest, failed } = await search(query, activeFilter);
  if (seq !== searchSeq || input.value.trim() !== query) return;

  if (!results.length && document.getElementById("search-results")) {
    displayEmptyDropdown(input, query, failed);
  }
  if (failed) return;

  if (typeof searchBarMain !== "undefined" && searchBarMain) {
    handleSendResultsToGA("search-bar-focus", query, results.length);
  } else {
    handleSendResultsToGA("search-bar-nav-focus", query, results.length);
  }

  if (results.length > 0) {
    displayResults(results, input, fromSuggest);
  }
});



if (searchBar) searchBar.addEventListener("keydown", (e) => {
  if (e.key === 'Enter') {
     e.preventDefault();
 }
  keyDownEvent(e);
});

const searchBtn = document.getElementById("search-btn");

if (searchBtn) {
  searchBtn.addEventListener('click', (e) => {
    e.preventDefault(); // lien « # » : pas d'ancre ajoutée à l'adresse avant de partir
    const query = document.getElementById("search-bar-main").value.trim();
    window.location.href = searchResultUrl(query);
  });
}

// Flèches haut/bas : seulement entre les résultats (a.search-result), plus entre les
// onglets de filtre. L'ancien départ « currentFocus = 3 » sautait en dur les 4 onglets
// d'aujourd'hui : un onglet ajouté dans le Designer décalait toute la navigation.
function keyDownEvent(e) {
  // Réponse vide en attente d'affichage : retirer les anciennes fiches avant toute sélection.
  if (showPendingEmpty && (e.keyCode == 40 || e.keyCode == 38 || e.keyCode == 13)) showPendingEmpty();
  var box = document.getElementById("search-results") || (typeof activeTab !== 'undefined' && document.querySelector(`div[data-w-tab="${activeTab}"] div.search-result-body, div[data-w-tab="${activeTab}"] div.search-result_body`));
  var x = box ? box.querySelectorAll("a.search-result") : null;
  if (e.keyCode == 40) {
    currentFocus++;
    addActive(x);
  } else if (e.keyCode == 38) {
    currentFocus--;
    addActive(x);
  } else if (e.keyCode == 13) {
    e.preventDefault();
    if (x && x[currentFocus]) {
      x[currentFocus].click();
    } else {
      const query = e.currentTarget.value.trim();
      if (query) window.location.href = searchResultUrl(query);
    }
  }
}

function addActive(x) {
  if (!x || !x.length) return false;
  removeActive(x);
  if (currentFocus >= x.length) currentFocus = 0;
  if (currentFocus < 0) currentFocus = x.length - 1;
  x[currentFocus].classList.add("autocomplete-active");
}

function removeActive(x) {
  for (var i = 0; i < x.length; i++) {
    x[i].classList.remove("autocomplete-active");
  }
}

function transformString(input) {
  return input
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function setItemWithExpiration(key, value, expirationInHours = 24) {
  const now = new Date();
  const expirationTime = now.getTime() + expirationInHours * 60 * 60 * 1000;
  const item = { value, expiration: expirationTime };
  localStorage.setItem(key, JSON.stringify(item));
}

// Stockage refusé (cookies bloqués : « The operation is insecure », WebView
// sans localStorage) : la lecture rend null au lieu de lever, sinon le moteur
// s'arrêtait au démarrage, sans résultats ni Entrée.
function removeStored(key) {
  try { localStorage.removeItem(key); } catch (e) { /* stockage refusé */ }
}

function getItemWithExpiration(key) {
  let itemStr;
  try {
    itemStr = localStorage.getItem(key);
  } catch (e) {
    return null;
  }
  if (!itemStr) return null;
  let item;
  try {
    item = JSON.parse(itemStr);
  } catch {
    // Self-heal: corrupted or pre-versioned raw-string value would otherwise
    // throw on init and break the entire finder for this user until they
    // manually clear localStorage in DevTools.
    removeStored(key);
    return null;
  }
  if (!item || typeof item.expiration !== 'number') {
    removeStored(key);
    return null;
  }
  const now = new Date();
  if (now.getTime() > item.expiration) {
    removeStored(key);
    return null;
  }
  return item.value;
}

// ---- corps de la requête (miroir : webflow-scripts/webflow/finder_v2/v2_query.py, profil H3keep+H7) ----
// Fonction pure : le banc de mesure l'exécute dans node et vérifie qu'elle envoie la requête mesurée.
//
// Par rapport à la requête du 07/04 (mesuré le 22/10 contre le live : plus de recherches à la
// bonne fiche, aucune régression sur les requêtes fréquentes) :
// - « début de mot » (H3keep) : chaque mot tapé doit commencer un mot de Name / Alias / Boost
//   (sous-champs .ledge / .sedge, n-grammes de début de mot). Ajouté AVANT la clause phrase de
//   chaque champ, qui reste : l'ordre des mots tapés n'a plus à être celui de la fiche, et le
//   préfixe n'est plus limité aux 20 premiers termes du dictionnaire (max_expansions).
// - Importance (H7) : (1,5 x Importance)^e au lieu de sqrt, avec e = 0,5 (= sqrt, inchangé)
//   jusqu'à 3 caractères et 0,25 à partir de 4. Sur les premières lettres le texte ne départage
//   pas, l'Importance garde son poids ; ensuite elle n'écrase plus une fiche mieux ciblée.
// Inchangé : flou 0 sur Boost et le corps (bruit « genou » -> Ménopause), prefix_length 1 sur le
// flou de Name / Alias (« otalgie » -> Gonalgie), filtre Filtres, suggestions sur le slug, tri.
function buildSearchBody(query, filter, page) {
  // Boost n'a pas de forme sans accent dans l'index : il reçoit le texte tapé. Le texte clinique
  // est cherché dans son sous-champ .fold (balises, codes HTML et accents retirés à l'indexation).
  // Les autres champs, .fold et les suggestions reçoivent le texte sans accents.
  var typed = query;
  query = foldForSearch(query);
  var nameFuzziness = query.length >= 5 ? 2 : query.length >= 4 ? "AUTO" : 0;

  function prefixClauses(field, edgeField, boost, text) {
    var edge = {}, phrase = {};
    edge[edgeField] = { query: text || query, operator: "AND", boost: boost };
    phrase[field] = { query: text || query, slop: 0, max_expansions: 20, boost: boost };
    return [{ match: edge }, { match_phrase_prefix: phrase }];
  }

  var should = []
    .concat(prefixClauses("Name", "Name.ledge", 4))
    .concat([{ match: { Name: { query: query, operator: "AND", fuzziness: nameFuzziness, prefix_length: 1, boost: 3 } } }])
    .concat(prefixClauses("Alias", "Alias.ledge", 1.5))
    .concat([{ match: { Alias: { query: query, operator: "OR", fuzziness: nameFuzziness, prefix_length: 1 } } }])
    .concat(prefixClauses("Boost", "Boost.sedge", 5, typed))
    .concat([
      { match: { Boost: { query: typed, operator: "OR", fuzziness: 0, boost: 4 } } },
      { match: { "Ordonnances médicales": { query: query, operator: "AND", fuzziness: 0, boost: 0.5 } } },
      { match: { "Conseils patient": { query: query, operator: "AND", fuzziness: 0, boost: 0.5 } } },
      { match: { "Informations cliniques - HTML.fold": { query: query, operator: "AND", fuzziness: 0, boost: 0.3 } } },
    ]);

  return {
    query: {
      function_score: {
        query: {
          bool: {
            must: [{ bool: { should: should, minimum_should_match: 1 } }],
            filter: filter ? [{ wildcard: { Filtres: `*${filter}*` } }] : [],
            must_not: !filter
              ? [{ bool: { must: [{ wildcard: { Filtres: `*only*` } }, { bool: { must_not: [{ term: { Filtres: `all-only` } }] } }] } }]
              : [],
          },
        },
        boost_mode: "multiply",
        script_score: {
          script: {
            source: "double i = doc[params.f].size() == 0 ? 1 : doc[params.f].value; return Math.pow(1.5 * i, params.e);",
            params: { f: "Importance", e: query.trim().length <= 3 ? 0.5 : 0.25 },
          },
        },
      },
    },
    suggest: {
      med_suggest: {
        prefix: query,
        completion: { field: "Slug", fuzzy: { fuzziness: 2 }, size: 10 },
      },
    },
    _source: ["Name", "Slug", "Logo_for_finder_URL", "Wording_Logo", "Filtres"],
    size: page ? RESULTS_PAGE_SIZE : 10,
    from: page ? (page - 1) * RESULTS_PAGE_SIZE : 0,
    sort: [
      { _score: { order: "desc" } },
      { Alias: { order: "desc", missing: "_last" } },
      { "Ordonnances médicales": { order: "desc", missing: "_last" } },
      { "Conseils patient": { order: "desc", missing: "_last" } },
    ],
  };
}

// Texte sans accents (« névralgies » -> « nevralgies », œ -> oe, ’ -> ') pour les champs qui
// gardent la forme sans accent de chaque mot (Name, Alias, ordonnances, conseils) et pour les
// suggestions sur le slug. Une requête accentuée y donnait deux mots à la même position : le
// flou était abandonné et des clauses de champs différents étaient fusionnées. Le texte affiché
// et celui du journal des recherches ne passent pas par ici.
function foldForSearch(q) {
  return String(q)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0153/g, "oe").replace(/\u0152/g, "OE")
    .replace(/\u00e6/g, "ae").replace(/\u00c6/g, "AE")
    .replace(/[\u2018\u2019]/g, "'");
}
// ---- fin du corps de la requête ----

function toResult(item) {
  const src = item._source || {};
  return {
    Name: src.Name,
    Slug: src.Slug,
    Img: src.Logo_for_finder_URL,
    wordingLogo: src.Wording_Logo,
    filtres: src.Filtres,
  };
}

// Pin the canonical fiche to #1 for known ambiguous short prefixes (see PINNED_FIRST).
// Liste : la première fiche présente gagne (les autres ne sont pas regardées).
function pinFirst(query, results) {
  const pinned = PINNED_FIRST[normalizeForBlocklist(query)];
  const pinSlugs = Array.isArray(pinned) ? pinned : (pinned ? [pinned] : []);
  for (var p = 0; p < pinSlugs.length; p++) {
    const pinIdx = results.findIndex((r) => r.Slug === pinSlugs[p]);
    if (pinIdx >= 0) {
      if (pinIdx > 0) results.unshift(results.splice(pinIdx, 1)[0]);
      break;
    }
  }
  return results;
}

async function search(query, filter, page) {
  try {
    // Block queries with no matching fiche (return empty instead of wrong fuzzy matches)
    if (isBlockedQuery(query)) {
      return { results: [], fromSuggest: false };
    }

    const ready = page ? null : readyFirstLetter(query, filter);
    if (ready) return { results: pinFirst(query, ready), fromSuggest: false, total: ready.length };

    lastServerContact = Date.now();
    lastRequest = fetchJson(`${ES_URL}/_search`, {
      method: "POST",
      headers: SEARCH_HEADERS,
      body: JSON.stringify(buildSearchBody(query, filter, page)),
    });
    const response = await lastRequest;

    const hits = response.data.hits.hits;
    var suggest = response.data.suggest && response.data.suggest.med_suggest;
    var suggestions = (suggest && suggest[0] && suggest[0].options) || [];

    const usingSuggestions = hits.length === 0 && suggestions.length > 0;
    const rawResults = usingSuggestions ? suggestions : hits;

    // Nombre total de fiches trouvées : la pagination de /search-result le lit ici, une
    // fois la réponse jugée à jour (elle ne se dessine plus depuis search(), où une
    // réponse dépassée la redessinait).
    var total = (response.data.hits.total && response.data.hits.total.value) || 0;

    const results = pinFirst(query, rawResults.map(toResult));

    return { results, fromSuggest: usingSuggestions, total };
  } catch (error) {
    console.error(error);
    lastFailure = String((error && error.message) || error).trim();
    return { results: [], fromSuggest: false, total: 0, failed: true };
  }
}

// Téléphone (< 480 px), champ principal (#search-bar-main, accueil) : la liste prend la
// largeur exacte du cadre du champ (son formulaire) et se pose 4 px dessous, encadrée
// comme sur ordinateur. Avant, elle débordait le champ de 8 px de chaque côté et la page
// se voyait sur ses bords. Le panneau de la loupe (#search-bar-nav) garde sa liste.
var MAIN_LIST_FRAME = "border: 1px solid var(--base-200, rgba(12, 14, 22, 0.2)); border-radius: 4px; overflow: hidden; box-shadow: 0 6px 16px -4px rgba(35, 38, 59, 0.15);";

function mainFieldFrame(input) {
  if (!input || input.id !== "search-bar-main" || !input.form) return null;
  if (window.matchMedia("(min-width: 480px)").matches) return null;
  return input.form.getBoundingClientRect();
}

function placeUnderMainField(list, frame) {
  list.style.width = `${frame.width}px`;
  list.style.left = `${frame.left + window.pageXOffset}px`;
  list.style.top = `${frame.bottom + window.pageYOffset + 4}px`;
}

// Fiche de deux modules (« Médecine générale & Rhumatologie ») : une icône par module,
// côte à côte, au lieu de l'image où les deux pastilles se chevauchent. Libellé inconnu :
// l'image de l'index.
var MODULE_ICONS = {
  "Médecine générale": "https://cdn.prod.website-files.com/604b9ac88b080efc7ce802bd/679772f5c754525604be565b_module-icon=moduleIcon-MG-16.svg",
  "Rhumatologie": "https://cdn.prod.website-files.com/604b9ac88b080efc7ce802bd/679772f508f722fd9d8889f0_module-icon=moduleIcon-Rhumato-16.svg",
  "Soins palliatifs": "https://cdn.prod.website-files.com/604b9ac88b080efc7ce802bd/679772f5dc51b632f1816365_module-icon=moduleIcon-SoinsPal-16.svg"
};

// Libellé écrit d'une fiche de deux modules : « MG & Rhumatologie » plutôt que
// « Médecine générale & Rhumatologie », pour tenir dans la colonne des modules.
// Le texte alternatif de l'icône garde le libellé complet.
function shortModuleLabel(wording) {
  var text = String(wording || "");
  return text.indexOf(" & ") === -1 ? text : text.replace("Médecine générale", "MG");
}

function moduleIconUrls(result) {
  var parts = String(result.wordingLogo || "").split(" & ");
  if (parts.length > 1 && parts.every(function (p) { return MODULE_ICONS[p]; })) {
    return parts.map(function (p) { return MODULE_ICONS[p]; });
  }
  return [result.Img];
}

// ---------- Modèle de ligne du Designer (barre de recherche, variante 1, 23/11/2026) ----------
// Le dessin d'une ligne de résultat vit dans le Designer Webflow, pas ici : le moteur
// recopie un modèle, si bien que le canvas montre ce qui sort. Modèle :
//   a.search-row > .search-row_title + .search-row_module > img.search-row_icon + .search-row_label
// - accueil : dans le gabarit #search-result, onglet « Tab 1 » (liste sous le champ) ;
// - /search-result : dans le bloc masqué .search-templates (combo is-page), lu par
//   search-result-filter, avec les modèles de pagination et de message.
// Sans modèle (gabarit de la barre de navigation, Designer d'avant), l'ancien dessin.
function searchRowModel(scope) {
  if (scope) return scope.querySelector(".search-row");
  var root = document.getElementById(searchBarMain ? "search-result" : "search-result-nav");
  return root ? root.querySelector(".search-row") : null;
}

// Champ principal de l'accueil (liste posée sous son cadre) ; sinon la barre du haut ou le
// panneau de la loupe, dont la liste garde sa place d'avant (fixe, sous la barre ; le panneau
// impose la sienne).
function isMainInput(input) {
  return input.id === "search-bar-main" || input.id === "search-bar-hp";
}

function buildSearchRow(model, result) {
  var row = model.cloneNode(true);
  row.removeAttribute("id");
  // Le modèle porte la combo is-template (display:none) : invisible tant qu'un ancien
  // moteur, qui ne le connaît pas, recopie le gabarit tel quel.
  row.classList.remove("is-template");
  row.classList.add("search-result");   // flèches du clavier, mesures (a.search-result)
  row.href = `${baseUrl}/pathologies/${result.Slug}`;
  var title = row.querySelector(".search-row_title");
  if (title) title.textContent = result.Name;
  // Le libellé écrit est masqué sur téléphone (Designer) : l'icône porte le libellé en
  // texte alternatif, le texte écrit n'est pas relu une deuxième fois.
  var label = row.querySelector(".search-row_label");
  if (label) {
    label.textContent = shortModuleLabel(result.wordingLogo);
    label.setAttribute("aria-hidden", "true");
  }
  var icon = row.querySelector(".search-row_icon");
  if (icon) {
    var urls = moduleIconUrls(result);
    icon.removeAttribute("srcset");
    icon.removeAttribute("sizes");
    icon.src = urls[0];
    icon.alt = result.wordingLogo || "";
    for (var i = urls.length - 1; i > 0; i--) {
      var more = icon.cloneNode(false);
      more.src = urls[i];
      more.alt = "";
      icon.parentNode.insertBefore(more, icon.nextSibling);
    }
  }
  return row;
}

// Variante 1 : la liste se pose 8 px sous le cadre du champ (.search-form), à sa largeur.
// Le cadre de la liste (coins, ombre, fond) est celui du gabarit dans le Designer.
function placeUnderSearchForm(list, input) {
  var frame = ((input.closest && input.closest(".search-form")) || input).getBoundingClientRect();
  list.style.position = "absolute";
  list.style.zIndex = "9999";
  list.style.left = `${frame.left + window.pageXOffset}px`;
  list.style.width = `${frame.width}px`;
  list.style.top = `${frame.bottom + window.pageYOffset + 8}px`;
}

// Barre du haut : liste deux fois plus large que le champ, calée sur son bord gauche.
// Si elle sortirait de l'écran (tablette, petit portable), on la cale sur le bord
// droit du champ, à 16 px au moins des bords de la fenêtre.
function placeNavList(list, inputRect) {
  var edge = 16;
  var width = Math.min(inputRect.width * 2, window.innerWidth - 2 * edge);
  var left = inputRect.left;
  if (left + width > window.innerWidth - edge) left = Math.max(edge, inputRect.right - width);
  list.style.width = `${width}px`;
  list.style.left = `${left}px`;
}

// Message seul (aucun résultat) sous un champ à modèle : même cadre que le gabarit.
var LIST_FRAME_V1 = "background: #fff; border-radius: 8px; padding: 16px; color: var(--neutral-500, #47505c); box-shadow: 0 0 0 1px var(--base-100, rgba(12, 14, 22, 0.1)), 0 16px 40px -12px rgba(35, 38, 59, 0.22);";

// Display the search results
function displayResults(results, input, fromSuggest) {
  let resultList = document.getElementById("search-results");
  let searchResultInner = "";
  currentFocus = -1;   // nouvelle liste : plus rien de surligné
  var model = searchRowModel();   // modèle de ligne du Designer, ou null (ancien dessin)

  if (resultList) {
    var searchResult = resultList.querySelector('#filter');
    if(searchResult){
      searchResultInner = searchResult.querySelector(`div[data-w-tab="Tab 1"] div.search-result-body, div[data-w-tab="Tab 1"] div.search-result_body`);
      searchResultInner.innerHTML = "";
    } else {
      resultList.remove();
      resultList = null;
    }
  }

  if (!resultList) {
    resultList = document.createElement("div");
    resultList.id = "search-results";

    const inputRect = input.getBoundingClientRect();
    const mainFrame = model ? null : mainFieldFrame(input);

    var mainModel = !!model && isMainInput(input);
    if (mainModel) {
      // Variante 1 : place seulement, le cadre est celui du gabarit dans le Designer.
      placeUnderSearchForm(resultList, input);
    } else if (window.matchMedia("(min-width: 480px)").matches) {
      // Barre du haut avec modèle : même place qu'avant, le cadre est celui du gabarit.
      if (!model) resultList.style.cssText = "box-shadow: 0 0 0 1px rgb(35 38 59 / 10%), 0 6px 16px -4px rgb(35 38 59 / 15%); border-radius: 4px; padding: 8px; background: #fff;";
      if (input.id === "search-bar-nav") {
        placeNavList(resultList, inputRect);
      } else {
        resultList.style.width = `${inputRect.width}px`;
        resultList.style.left = `${inputRect.left}px`;
      }
    } else if (!mainFrame) {
      resultList.style.width = `calc(100% - 1rem)`;
      resultList.style.marginLeft = '.5rem';
      resultList.style.marginRight = '.5rem';
    }
    if (!mainModel) {
      resultList.style.position = (input.id == "search-bar-main" || input.id == "search-bar-hp") ? "absolute" : "fixed";
      resultList.style.top =
        (input.id == "search-bar-main" || input.id == "search-bar-hp")
          ? `${inputRect.bottom + window.pageYOffset + 5}px`
          : `${inputRect.bottom + (model ? 8 : 5)}px`;
      if (mainFrame) {
        resultList.style.cssText += MAIN_LIST_FRAME;
        placeUnderMainField(resultList, mainFrame);
      }
      resultList.style.zIndex = (input.id == "search-bar-main" || input.id == "search-bar-hp") ? "9999" : "10000";
      if (!model) resultList.style.background = "white";
    }

    let searchResultOriginal = searchBarMain ? document.querySelector('#search-result') : document.querySelector('#search-result-nav');
    if (!searchResultOriginal) return;
    var searchResult = searchResultOriginal.cloneNode(true);
    searchResult.id = "filter";
    searchResult.style.display = "block";
    // Le modèle de ligne reste dans le gabarit d'origine ; la copie affichée ne le garde pas.
    searchResult.querySelectorAll(".search-row").forEach(function (row) { row.parentNode.removeChild(row); });
    if(!searchBarMain){
        const scrollContainer = searchResult.querySelector('.search-result-tabs, .search-result_tabs');
        const scrollContent = searchResult.querySelector('.srt-menu, .search-result_tabs-menu');

        // Défilement au survol : utile seulement quand la rangée des filtres déborde du cadre.
        // Sans débordement, (contenu - cadre) est négatif et la rangée suivait la souris vers la droite.
        scrollContent.addEventListener('mousemove', (e) => {
            const containerWidth = scrollContainer.offsetWidth;
            const overflow = scrollContent.scrollWidth - containerWidth;
            if (!(containerWidth > 0) || overflow <= 0) {
                scrollContent.style.transform = '';
                return;
            }
            const mouseX = e.clientX - scrollContainer.getBoundingClientRect().left;
            const scrollPercentage = Math.min(1, Math.max(0, mouseX / containerWidth));
            scrollContent.style.transform = `translateX(${-overflow * scrollPercentage}px)`;
        });
    }
    searchResultInner = searchResult.querySelector(`div[data-w-tab="Tab 1"] div.search-result-body, div[data-w-tab="Tab 1"] div.search-result_body`)
    searchResult.querySelectorAll('a').forEach((link, index) => {
      if (activeFilter) {
        if (index === 0) link.classList.remove('w--current');
        if (activeFilter == transformString(link.innerText)) {
            link.classList.add('w--current');
            lastActiveTab = link.getAttribute('data-w-tab');
        }
      }
      link.addEventListener('click', (el) => {
          el.preventDefault();
          stringifiedFilter = transformString(el.target.innerText);
          activeFilter = el.target.innerText != "Tous les résultats" ? stringifiedFilter : "";
          try { setItemWithExpiration('filterTemp', activeFilter, 24); } catch (e) { /* stockage refusé : filtre gardé pour cette page */ }
          // Onglet précédent cherché dans CETTE liste, et absent toléré.
          var previous = (link.closest('#filter') || document).querySelector('a[data-w-tab="' + lastActiveTab + '"]');
          if (previous) previous.classList.remove('w--current');
          el.currentTarget.classList.add('w--current')
          lastActiveTab = el.currentTarget.getAttribute('data-w-tab');
          // Téléphone : l'onglet choisi passe en tête de la rangée (order: -1 du Designer) ;
          // la rangée revient au début pour qu'il reste à l'écran.
          var menu = link.closest('.srt-menu, .search-result_tabs-menu');
          if (menu) menu.scrollLeft = 0;
          clickEvent(activeFilter);
      })
    })

    resultList.appendChild(searchResult);
    document.querySelector("body").appendChild(resultList);
  }

  // Téléphone, champ principal : lignes de 48 px et texte à 16 px, comme dans le panneau
  // de la loupe. Marges plutôt que gap (navigateurs anciens).
  var mainRows = !!mainFieldFrame(input);

  if (fromSuggest && searchResultInner && typeof searchResultInner.appendChild === 'function') {
    const info = document.createElement("div");
    info.textContent = `0 résultats trouvés pour "${input.value}". Voici quelques suggestions :`;
    info.style.padding = (mainRows || model) ? "8px 12px 4px" : "4px 8px";
    info.style.fontSize = "13px";
    info.style.color = "#555";
    info.style.marginBottom = "4px";
    searchResultInner.appendChild(info);
  }


  if (!searchResultInner || typeof searchResultInner.appendChild !== 'function') return;

  results.forEach((result, index) => {
    if (result.filtres && result.filtres.includes("only")){
      let filter;
      if (activeFilter == "") {
        filter = "all";
      } else {
        filter = transformString(activeFilter);
      }
      if (!result.filtres.includes(filter)) return;
    }
    if (model) {
      var row = buildSearchRow(model, result);
      row.addEventListener("click", function (event) {
        event.preventDefault();
        handleSendClickResultToGA(input.id, input.value || "", result.Slug, index + 1);
        window.location.href = `${baseUrl}/pathologies/${result.Slug}`;
      });
      searchResultInner.appendChild(row);
      return;
    }
    const resultElement = document.createElement("a");

    resultElement.classList.add("search-result");
    const div =  document.createElement('div');

    div.style.cssText = "display: flex; align-items: center; padding: 4px; color: #0c0e16; font-size: 14px;border-radius:4px;white-space: nowrap;";
    div.style.backgroundColor = "transparent";

    var withLabel = window.matchMedia("(min-width: 480px)").matches && input.id != "search-bar-nav";
    if (withLabel){
      div.appendChild(document.createTextNode(result.wordingLogo));
      div.style.padding = "2px 8px";
    }
    moduleIconUrls(result).forEach(function (src, i) {
      const img = document.createElement("img");
      img.style.minWidth = "20px";
      img.style.height = "20px";
      img.setAttribute("src", src);
      // Icône seule (téléphone, barre de navigation) : la première porte le libellé en
      // texte alternatif ; à côté du libellé écrit, les icônes sont décoratives.
      img.alt = (!withLabel && i === 0) ? (result.wordingLogo || "") : "";
      if (i > 0) img.style.marginLeft = "4px";
      else if (withLabel) img.style.marginLeft = "5px";
      div.appendChild(img);
    });

    resultElement.style.cssText =
      "text-decoration: none; color: #0c0e16; padding: 8px 8px; display: flex; align-items: center; justify-content:space-between; font-size: 14px; border-radius: 4px;";
    if (mainRows) {
      resultElement.style.padding = "12px";
      resultElement.style.fontSize = "1rem";
      resultElement.style.borderRadius = "0";
      div.style.padding = "0";
      div.style.marginLeft = "12px";
    }

    resultElement.addEventListener("click", function(event) {
      event.preventDefault();
      handleSendClickResultToGA(input.id, input.value || "", result.Slug, index + 1);
      window.location.href = `${baseUrl}/pathologies/${result.Slug}`;
    });

    resultElement.href = `${baseUrl}/pathologies/${result.Slug}`;
    resultElement.onmouseover = function () { this.style.background = "rgb(240,243,255)"; };
    resultElement.onmouseout  = function () { this.style.background = "none"; };

    resultElement.appendChild(document.createTextNode(result.Name));
    resultElement.appendChild(div);

    searchResultInner.appendChild(resultElement);
  });
}

// -------- Update query counts (Tunisia removed) --------
// Clé d'une requête : texte NFC, espaces de bord retirés, minuscules. Une même clé =
// un même document de comptage, et un seul comptage par page.
function queryKey(query) {
  return String(query).normalize("NFC").trim().toLowerCase();
}

// Identifiant du document d'une requête : SHA-1 de sa clé.
async function queryDocId(query) {
  var key = queryKey(query);
  var buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(key));
  return Array.prototype.map.call(new Uint8Array(buf), function (b) {
    return ("0" + b.toString(16)).slice(-2);
  }).join("");
}

// Script stocké sur le serveur (finder-query-log) : heure du serveur, création des
// requêtes neuves, rien de créé pour une sortie sans clic sur une requête jamais comptée.
var QUERY_LOG_SCRIPT_ID = "finder-query-log";

async function updateQueryCount(query, results = true, click = true) {
  try {
    const currentHost = window.location.hostname;

    // Only log production; ignore staging/sandbox
    let indexName = "";
    if (currentHost.includes("ordotype.fr")) {
      indexName = "search-queries";
    } else if (
      currentHost.includes("sandbox-ordotype.webflow.io") ||
      currentHost.includes("ordotype.webflow.io")
    ) {
      console.log("Aucune action requise pour l'environnement de staging/sandbox.");
      return;
    } else {
      console.error("Domaine non reconnu, aucune action effectuée.");
      return;
    }

    // Ni lettre ni chiffre (« ???? », « .... », « / ») : rien à compter.
    if (!/[\p{L}\p{N}]/u.test(query)) return;
    // Sans SHA-1 du navigateur (page non sécurisée, très vieille WebView) : pas de comptage.
    if (!window.crypto || !crypto.subtle || typeof TextEncoder === "undefined") return;

    var id = await queryDocId(query);
    // retry_on_conflict : deux visiteurs qui comptent la même requête au même instant.
    var updateUrl = `${ES_BASE_URL}${indexName}/_update/${id}?retry_on_conflict=3`;
    // Public by design (it ships to every browser): key limited to `search-queries`.
    var headers = {
      "Content-Type": "application/json",
      Authorization:
        "ApiKey N3B6V3M2QUJ6bmczS0FNZFQyS046Z0RDS0FXZWVTRUdTUkVqcFZfVHJidw==",
    };
    await fetchJson(updateUrl, {
      method: "POST",
      headers: headers,
      body: JSON.stringify({
        scripted_upsert: true,
        upsert: {},
        script: {
          id: QUERY_LOG_SCRIPT_ID,
          params: { kind: click ? "count" : "noclick", results: !!results, query: query },
        },
      }),
    });
  } catch (error) {
    console.error(`Error updating query count: ${error.message}`);
  }
}

