var params = new URLSearchParams(location.search);
var query = params.get("query");
// Nombre, pas texte : « 1 » venu de l'adresse ne valait pas 1 dans la pagination
// (page courante jamais surlignée à l'arrivée). Au moins 1 : « page=-1 » faisait
// échouer la requête Elastic (from négatif).
var page = Math.max(1, parseInt(params.get("page"), 10) || 1);
var activeTab  = "Tab 1";
var displaySeq = 0;   // dernière liste demandée : une réponse plus ancienne est ignorée
var shownQueries = new Set();   // show_search_results envoyé une fois par requête et par page

// Dans le bundle, remplace l'inputEvent de l'index (liste déroulante) : sur cette page,
// la liste est la page elle-même. La frappe y est déjà suivie par onLiveInput (plus bas,
// sur les deux champs) : relancer displayAll ici doublait chaque recherche Elastic.
async function inputEvent(input, e) {
  currentFocus = -1;
}

// Retour en haut de la liste au changement de page : sinon la nouvelle page s'affichait
// sous les yeux d'un lecteur resté en bas, sur la pagination.
function goToPage(n) {
  page = n;
  displayAll();
  window.scrollTo(0, 0);
}

// ---------- Modèles du Designer (variante 1, 23/11/2026) ----------
// Le bloc masqué .search-templates de la page porte les modèles : ligne (a.search-row,
// combo is-page, voir buildSearchRow dans l'index), message (.search-message) et
// pagination (.search-pagination_item, combos is-current, is-ellipsis, is-arrow,
// is-arrow + is-next). Le moteur les recopie : le dessin se règle dans le Designer.
// Sans ce bloc, l'ancien dessin en styles en ligne.
function pageModel(selector) {
  return document.querySelector(".search-templates " + selector);
}

function pageMessage(text) {
  var model = pageModel(".search-message");
  if (!model) return null;
  var msg = model.cloneNode(true);
  msg.removeAttribute("id");
  msg.textContent = text;
  return msg;
}

// Cases de la pagination : 7 au plus, « … » pour les pages sautées.
function pageSlots(current, totalPages) {
  var slots = [], n;
  if (totalPages <= 7) {
    for (n = 1; n <= totalPages; n++) slots.push(n);
  } else if (current <= 4) {
    slots = [1, 2, 3, 4, 5, "…", totalPages];
  } else if (current > totalPages - 4) {
    slots = [1, "…"];
    for (n = totalPages - 4; n <= totalPages; n++) slots.push(n);
  } else {
    slots = [1, "…", current - 1, current, current + 1, "…", totalPages];
  }
  return slots;
}

function displayPaginationFromModels(totalPages, query, paginationDiv) {
  var models = {
    page: pageModel(".search-pagination_item:not(.is-current):not(.is-ellipsis):not(.is-arrow)"),
    current: pageModel(".search-pagination_item.is-current"),
    ellipsis: pageModel(".search-pagination_item.is-ellipsis"),
    prev: pageModel(".search-pagination_item.is-arrow:not(.is-next)"),
    next: pageModel(".search-pagination_item.is-arrow.is-next")
  };
  if (!models.page || !models.current) return false;
  paginationDiv.innerHTML = "";
  paginationDiv.removeAttribute("style");
  if (totalPages <= 1) return true;   // une seule page : pas de pagination
  var href = function (n) { return `${baseUrl}/search-result?query=${encodeURIComponent(query || '')}&page=${n}`; };
  var link = function (model, n) {
    var a = model.cloneNode(true);
    a.removeAttribute("id");
    a.href = href(n);
    a.addEventListener("click", function (event) { event.preventDefault(); goToPage(n); });
    return a;
  };
  var arrow = function (model, n, label, enabled) {
    if (!model) return;
    var a = link(model, n);
    a.setAttribute("aria-label", label);
    // Première ou dernière page : la flèche garde sa place, invisible et hors du clavier.
    if (!enabled) { a.style.visibility = "hidden"; a.setAttribute("tabindex", "-1"); a.setAttribute("aria-hidden", "true"); }
    paginationDiv.appendChild(a);
  };
  arrow(models.prev, page - 1, "Page précédente", page > 1);
  pageSlots(page, totalPages).forEach(function (slot) {
    if (slot === "…") {
      if (!models.ellipsis) return;
      var gap = models.ellipsis.cloneNode(true);
      gap.removeAttribute("id");
      gap.setAttribute("aria-hidden", "true");
      paginationDiv.appendChild(gap);
      return;
    }
    var a = link(slot === page ? models.current : models.page, slot);
    a.textContent = String(slot);
    a.setAttribute("aria-label", "Page " + slot);
    if (slot === page) a.setAttribute("aria-current", "page");
    paginationDiv.appendChild(a);
  });
  arrow(models.next, page + 1, "Page suivante", page < totalPages);
  return true;
}

function displayPagination(totalResults, query){
    // Même taille de page que la requête Elastic.
    const totalPages = Math.ceil(totalResults / RESULTS_PAGE_SIZE);
    const paginationDiv = document.querySelector(`div[data-w-tab="${activeTab}"] div#pagination`);
    if (!paginationDiv) return;
    if (displayPaginationFromModels(totalPages, query, paginationDiv)) return;
    paginationDiv.innerHTML = '';
    paginationDiv.style.cssText = "display: flex; justify-content: center; grid-column-gap: .5rem; align-items: center;"

    const activeColor = baseUrl.includes('ordotype') ? '#3454f6' : '#4ade80';
  
    if (totalPages <= 7) {
      for (let index = 1; index <= totalPages; index++) {
        let link  = document.createElement('a');
        link.style.cssText = 'text-decoration: none;margin: 0px 10px; font-weight: 600; color: #0c0e16;';
        if (index === page) link.style.cssText = `background-color: ${activeColor}; color: white; width: 2.5rem; height: 2.5rem; display: flex; align-items: center; justify-content: center; border-radius: 6px; padding: 0; text-decoration: none;`;
        link.setAttribute('href', `${baseUrl}/search-result?query=${encodeURIComponent(query || '')}&page=${index}`);
        let number = document.createTextNode(index);
        link.addEventListener('click', (event) => {
          event.preventDefault();
          goToPage(index);
        });
        link.appendChild(number);
        paginationDiv.appendChild(link);
      }
    } else {
      for (let index = 1; index < 8; index++) {
        let link = document.createElement('a');
        link.style.cssText = 'text-decoration: none;margin: 0px 10px; font-weight: 600; color: #0c0e16;';
        if (page <= 4 && index === page) link.style.cssText = `background-color: ${activeColor}; color: white; width: 2.5rem; height: 2.5rem; display: flex; align-items: center; justify-content: center; border-radius: 6px; padding: 0; text-decoration: none;`;
        
        let number = document.createTextNode(index);
        let href = index;
        switch (index) {
          case 2:
            if (page > 4) number = document.createTextNode('...');
            break;
          case 3:
            if (page > 4) {
              number = document.createTextNode(parseInt(page) - 1);
              href = parseInt(page) - 1;
            } 
            if (page > totalPages - 3) { 
              number = document.createTextNode(totalPages - 4);
              href = totalPages - 4;
            }
            break;
          case 4:
            if (page > 4) {
              number = document.createTextNode(page);
              href = page;
            } 
            if (page > 4 && (page <= totalPages - 3)) link.style.cssText = `background-color: ${activeColor}; color: white; width: 2.5rem; height: 2.5rem; display: flex; align-items: center; justify-content: center; border-radius: 6px; padding: 0; text-decoration: none;`;
            if (page > totalPages - 3) { 
              number = document.createTextNode(totalPages - 3);
              href = totalPages - 3;
              if (page === totalPages - 3) link.style.cssText = `background-color: ${activeColor}; color: white; width: 2.5rem; height: 2.5rem; display: flex; align-items: center; justify-content: center; border-radius: 6px; padding: 0; text-decoration: none;`;
            }
            break;
          case 5: 
            if (page > 4) {
              number = document.createTextNode(parseInt(page) + 1);
              href = parseInt(page) + 1;
            } 
            if (page > totalPages - 3) { 
              number = document.createTextNode(totalPages - 2);
              href = totalPages - 2;
              if (page === totalPages - 2) link.style.cssText = `background-color: ${activeColor}; color: white; width: 2.5rem; height: 2.5rem; display: flex; align-items: center; justify-content: center; border-radius: 6px; padding: 0; text-decoration: none;`;
            }
            break;
          case 6:
            if (page > totalPages - 3) {
              number = document.createTextNode(totalPages - 1);
              href = totalPages - 1;
              if (page === totalPages - 1) link.style.cssText = `background-color: ${activeColor}; color: white; width: 2.5rem; height: 2.5rem; display: flex; align-items: center; justify-content: center; border-radius: 6px; padding: 0; text-decoration: none;`;
            } else {
              number = document.createTextNode('...');
            }
            break;
          case 7:
            number = document.createTextNode(totalPages);
            href = totalPages;
            if (page === totalPages) link.style.cssText = `background-color: ${activeColor}; color: white; width: 2.5rem; height: 2.5rem; display: flex; align-items: center; justify-content: center; border-radius: 6px; padding: 0; text-decoration: none;`;
            break;
          default:
            break;
        }
  
          link.setAttribute('href', `${baseUrl}/search-result?query=${encodeURIComponent(query || '')}&page=${href}`);
          link.addEventListener('click', (event) => {
             event.preventDefault();
             goToPage(href);
          })
          link.appendChild(number);
          paginationDiv.appendChild(link);
      }
    }
  }

function clearAllPagination() {
  document.querySelectorAll('#pagination').forEach((p) => {
    p.innerHTML = '';
    p.style.cssText = '';
  });
}

// Titre au-dessus de la liste (audit design #63) : « 7 résultats pour « angine » ».
// Le nombre est le total Elastic de l'onglet actif (le filtre de module est dans la
// requête), toutes pages confondues. Un seul titre, déplacé dans l'onglet affiché ;
// retiré sans requête et sans résultat (le message existant le dit déjà).
// Classes du site (heading-h2-docs : 20 px, 18 px sous 768 px ; margin-bottom
// margin-xsmall : 8 px) et jeton de couleur --base-900. Pas la classe
// text-color-base-900 : sous 480 px elle impose aussi font-size 12px dans Webflow
// (titre plus petit que les résultats).
// La requête passe par textContent, jamais par innerHTML. Le h2#search-title prévu
// dans Webflow reste vide : il est masqué, et en double (même id) dans la page.
var resultsTitle = null;
function setResultsTitle(resultList, total, shownQuery) {
  if (!total) {
    if (resultsTitle && resultsTitle.parentNode) resultsTitle.parentNode.removeChild(resultsTitle);
    return;
  }
  if (!resultsTitle) {
    resultsTitle = document.createElement('div');
    resultsTitle.className = 'margin-bottom margin-xsmall';
    // 16 px de chaque côté : le texte des résultats (padding des liens, plus bas) et la
    // gouttière. Pas les classes padding-* : dans ce projet Webflow, la combinaison
    // padding-small + padding-horizontal est en display:none (c'est elle qui masque le
    // h2#search-title d'origine) et padding-left + padding-small a sa propre variante.
    resultsTitle.style.padding = '0 16px';
    var heading = document.createElement('h1');
    heading.className = 'heading-h2-docs';
    heading.style.color = 'var(--base-900)';
    heading.setAttribute('aria-live', 'polite');
    // Requête longue sans espace : retour à la ligne au lieu d'élargir la page (390 px).
    heading.style.overflowWrap = 'break-word';
    resultsTitle.appendChild(heading);
  }
  if (resultsTitle.nextSibling !== resultList) resultList.parentNode.insertBefore(resultsTitle, resultList);
  // Espaces insécables : le nombre reste avec son mot, les guillemets avec la requête.
  resultsTitle.firstChild.textContent = total.toLocaleString('fr-FR') + '\u00A0' +
    (total > 1 ? 'résultats' : 'résultat') + ' pour «\u00A0' + shownQuery + '\u00A0»';
}

async function displayAll(){
    var seq = ++displaySeq;
    let resultList = document.querySelector(`div[data-w-tab="${activeTab}"] div.search-result-body, div[data-w-tab="${activeTab}"] div.search-result_body`);
    if (!resultList) return;
    if (!query) {
      resultList.innerHTML = '';
      setResultsTitle(resultList, 0);
      // Arrivée sans requête (lien du menu, adresse tapée) : la page restait blanche.
      var emptyText = "Saisissez le nom d’une pathologie dans la barre de recherche.";
      var msg = pageMessage(emptyText);
      if (!msg) {
        msg = document.createElement("div");
        msg.textContent = emptyText;
        // 16 px : aligné sur le texte des résultats (et sur le titre), plus collé au bord.
        msg.style.cssText = "padding: 8px 16px; font-size: 16px; color: #555;";
      }
      resultList.appendChild(msg);
      clearAllPagination();
      return;
    }

    let searchResult;
    try {
      searchResult = await search(query, activeFilter, page);
    } catch (err) {
      console.error("search() failed:", err);
      return;
    }
    // Liste en direct : une frappe ou un changement de page plus récent a déjà relancé
    // la recherche, cette réponse est dépassée.
    if (seq !== displaySeq) return;
    const { results = [], fromSuggest = false, total = 0, failed = false } = searchResult || {};
    var shownQuery = query;

    // Page au-delà de la dernière (lien ou favori de l'ancienne pagination, qui
    // affichait jusqu'au double de pages) : on sert la dernière page réelle au lieu
    // de « 0 résultats… suggestions ».
    if (total > 0 && (page - 1) * RESULTS_PAGE_SIZE >= total) {
      page = Math.ceil(total / RESULTS_PAGE_SIZE);
      return displayAll();
    }

    resultList.innerHTML = '';
    currentFocus = -1;
    // Suggestions (fromSuggest) : total vaut 0, le message « 0 résultats trouvés » reste seul.
    setResultsTitle(resultList, results.length && !fromSuggest ? total : 0, shownQuery);

    // Recherche en échec, à distinguer de « aucun résultat ».
    if (failed) {
      const notice = failureNotice();
      notice.style.padding = "8px 16px";
      resultList.appendChild(notice);
      clearAllPagination();
      return;
    }

    // Aucun résultat et aucune suggestion
    if (results.length === 0) {
      const noneText = `Pas de résultats pour «\u00A0${query}\u00A0». Vérifiez l'orthographe de votre recherche.`;
      let msg = pageMessage(noneText);
      if (!msg) {
        msg = document.createElement("div");
        msg.textContent = noneText;
        msg.style.padding = "8px 16px";
        msg.style.fontSize = "16px";
        msg.style.color = "#555";
      }
      resultList.appendChild(msg);
      clearAllPagination();
      return;
    }
  
    // Cas "fallback sur les suggestions"
    if (fromSuggest) {
      const suggestText = `0 résultats trouvés pour «\u00A0${query}\u00A0». Voici quelques suggestions\u00A0:`;
      let info = pageMessage(suggestText);
      if (!info) {
        info = document.createElement("div");
        info.textContent = suggestText;
        info.style.padding = "4px 16px 8px";
        info.style.fontSize = "14px";
        info.style.color = "#555";
      }
      resultList.appendChild(info);
    }

    displayPagination(total, query);
    // Affichage mesuré comme dans la liste déroulante (avec résultats seulement) : GA ne
    // voyait rien de cette page (l'inputEvent de l'index, qui mesure ailleurs, est
    // remplacé ici). Une fois par requête : un changement de page ou d'onglet n'est pas
    // un nouvel affichage, et ne doit pas gonfler les affichages face aux clics.
    if (!shownQueries.has(shownQuery)) {
      shownQueries.add(shownQuery);
      handleSendResultsToGA("search-result-page", shownQuery, results.length);
    }

    var rowModel = pageModel(".search-row");
    results.forEach((result, index) => {
        if (result.filtres && result.filtres.includes("only")){
          let filter;
          if (activeFilter == "") {
            filter = "all";
          }else {
            filter = transformString(activeFilter);
          }
          if (!result.filtres.includes(filter)) return;
        }
        var position = (page - 1) * RESULTS_PAGE_SIZE + index + 1;
        if (rowModel) {
          var row = buildSearchRow(rowModel, result);
          row.addEventListener("click", function (event) {
            event.preventDefault();
            handleSendClickResultToGA("search-result-page", shownQuery, result.Slug, position);
            window.location.href = `${baseUrl}/pathologies/${result.Slug}`;
          });
          resultList.appendChild(row);
          return;
        }
        const resultElement = document.createElement("a");
    
        const img = document.createElement("img");
        img.style.minWidth = "16px";
        img.style.height = "16px";
        
      // Adjust height for mobile devices
        if (window.matchMedia("(max-width: 480px)").matches) {
          img.style.minWidth = "20px";
          img.style.height = "20px";  
        }
  
        resultElement.classList.add("search-result");
        const div =  document.createElement('div');
    
        // Check the gratos value and set the image source or make it invisible
        img.setAttribute("src", result.Img);
        div.style.cssText = "background-color: #0c0e160d; display: flex; align-items: center; padding: 4px; color: #0c0e16b3; font-size: 14px;border-radius:4px;";
  
       // Change background color to transparent on mobile
        if (window.matchMedia("(max-width: 480px)").matches) {
        div.style.backgroundColor = "transparent";
        }
      
        if (window.matchMedia("(min-width: 480px)").matches){
          div.appendChild(document.createTextNode(result.wordingLogo));
          img.style.marginLeft = "5px";  // Add some space between the image and the text
          div.style.padding = "2px 8px";
        } 
        div.appendChild(img);
    
        resultElement.style.cssText =
           "text-decoration: none; color: #0c0e16; font-size: 16px; padding-top: 16px; padding-bottom: 16px; padding-left: 16px; padding-right: 8px; display: flex; align-items: center; justify-content:space-between";
    
        // Clic mesuré comme dans la liste déroulante (GA ne voyait aucun clic de cette page).
        resultElement.addEventListener("click", function(event) {
            event.preventDefault();
            handleSendClickResultToGA("search-result-page", shownQuery, result.Slug, position);
            window.location.href = `${baseUrl}/pathologies/${result.Slug}`;
        });
    
        //if (index === 0) resultElement.classList.add("autocomplete-active");
        resultElement.href = `${baseUrl}/pathologies/${result.Slug}`;
        resultElement.onmouseover = function () {
            this.style.background = "rgb(240,243,255)";
        };
        resultElement.onmouseout = function () {
            this.style.background = "none";
        };
    
        // Append elements to the resultElement
        resultElement.appendChild(document.createTextNode(result.Name));  // Add text node after img
        resultElement.appendChild(div)
  
        resultList.appendChild(resultElement);
    });
  }


  function onReady(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else {
      fn();
    }
  }

  // transformString(), search(), setItemWithExpiration(), activeFilter, etc. are
  // provided by ordotype-index-*.js, which is guaranteed present because this file
  // is concatenated with it into search-result-bundle.js (loaded on /search-result).
  // The onReady guard below is defense-in-depth in case this file ever runs alone.

  onReady(function() {
    // Bail quietly if the index half isn't present (e.g. this file somehow ran
    // alone) instead of throwing "activeFilter is not defined" - Sentry
    // ORDOTYPE-FRONTEND-19J. In the bundle the index is always present.
    if (typeof search !== "function") {
      console.warn("[search-result-filter] index not loaded - skipping filter setup");
      return;
    }

    document.querySelectorAll('#filter a').forEach((link) => {
        link.addEventListener('click', (el) => {
            activeTab = el.currentTarget.getAttribute('data-w-tab');
            stringifiedFilter = transformString(el.target.innerText);
            activeFilter = el.target.innerText != "Tous les résultats" ? stringifiedFilter : "";
            try { setItemWithExpiration('filterTemp', activeFilter, 24); } catch (e) { /* stockage refusé : filtre gardé pour cette page */ }
            page = 1;
            displayAll();
            // Téléphone : le filtre choisi passe en tête de la rangée (order: -1 du Designer)
            // mais la rangée gardait son défilement : il sortait de l'écran par la gauche.
            // Retour au début après le traitement de l'onglet par Webflow (même remise à
            // zéro que la liste de l'accueil).
            var menu = el.currentTarget.closest('#filter');
            if (menu) requestAnimationFrame(function () { menu.scrollLeft = 0; });
        })
    })

    // Defer programmatic tab switch + initial render until after Webflow's
    // w-tabs widget has bound its handlers. Otherwise link.click() silently
    // no-ops, leaving the visible tab on Tab 1 while results get written to
    // whichever tab matches the stored filterTemp - looks like "no results".
    // The tab click handler above already renders: render here only when no stored
    // filter selected a tab (it used to render twice, the first search thrown away).
    requestAnimationFrame(() => {
        var tabClicked = false;
        document.querySelectorAll('#filter a').forEach((link) => {
            if (transformString(link.innerText) == activeFilter) {
              activeTab = link.getAttribute('data-w-tab');
              link.click();
              tabClicked = true;
            }
        });
        // Sans requête aussi : displayAll écrit le message d'accueil (la page était blanche).
        if (!tabClicked) displayAll();
        // Ordinateur, sans requête : le curseur attend dans le champ de la barre du haut
        // (le champ du téléphone a déjà autofocus dans le Designer).
        if (!query) {
          var navBar = document.getElementById('search-bar-nav');
          if (navBar && navBar.offsetParent && !navBar.value) {
            try { navBar.focus({ preventScroll: true }); } catch (e) { navBar.focus(); }
          }
        }
    });

    // Live-refresh the main result list as the user types. Bind both bars
    // because /search-result actually renders both #search-bar-main (the
    // autofocused, prominently visible one inside .search-block-results) and
    // #search-bar-nav (the top navbar). The ordotype-index-*.js binding picks
    // only one based on viewport, so the other bar would otherwise be inert.
    // Adaptive debounce mirrors the index file's pattern (0ms for short
    // queries, 150ms once typing has length).
    let liveDebounce;
    const onLiveInput = (bar) => {
      clearTimeout(liveDebounce);
      const v = bar.value.trim();
      const delay = v.length <= 2 ? 0 : 150;
      liveDebounce = setTimeout(() => {
        query = v;
        page = 1;
        displayAll();
      }, delay);
    };
    ['search-bar-main', 'search-bar-nav'].forEach((id) => {
      const bar = document.getElementById(id);
      if (!bar) return;
      // Le champ visible (téléphone : #search-bar-main, ordinateur : #search-bar-nav)
      // reprend la requête de l'adresse ; il restait vide sur la page de ses résultats.
      // data-prefill (retiré à la première frappe) : l'index n'y voit pas une nouvelle
      // recherche (isPrefilled). Pas defaultValue : le bouton « Effacer » (type="reset")
      // remettrait la requête au lieu de vider le champ.
      if (query && !bar.value) {
        bar.value = query;
        bar.setAttribute('data-prefill', query);
        bar.addEventListener('input', function clearPrefill() {
          bar.removeAttribute('data-prefill');
          bar.removeEventListener('input', clearPrefill);
        });
      }
      bar.addEventListener('input', () => onLiveInput(bar));
    });
  });
