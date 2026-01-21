const DASHBOARD = document.getElementById("dashboard");
const COMPANY_TEMPLATE = document.getElementById("company-tile-template");
const INDUSTRY_TEMPLATE = document.getElementById("industry-section-template");
const LAST_REFRESH = document.getElementById("last-refresh");
const STATUS_MESSAGE = document.getElementById("status-message");
const EMPTY_STATE = document.getElementById("empty-state");
const SEARCH = document.getElementById("search");

const COMPANIES_URL =
  "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/master/data/constituents.json";
const WIKI_SOURCE_URL =
  "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies";
const COMPANY_SOURCES = [
  COMPANIES_URL,
  `https://cors.isomorphic-git.org/${WIKI_SOURCE_URL}`,
];
const QUOTE_ENDPOINT =
  "https://query1.finance.yahoo.com/v7/finance/quote?symbols=";
const QUOTE_SOURCES = [
  (url) => `https://cors.isomorphic-git.org/${url}`,
  (url) => `https://corsproxy.io/?${url}`,
  (url) => url,
];

const UPDATE_INTERVAL_MS = 60_000;
const BATCH_SIZE = 60;

let companies = [];
let tilesBySymbol = new Map();
let industrySections = new Map();
let latestQuotes = new Map();

const numberFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

const percentFormatter = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 2,
});

const sortByName = (a, b) => a.name.localeCompare(b.name);

const showEmptyState = (message) => {
  EMPTY_STATE.classList.remove("hidden");
  EMPTY_STATE.querySelector("p").textContent = message;
};

const hideEmptyState = () => {
  EMPTY_STATE.classList.add("hidden");
};

const fetchWithFallback = async (urls, options) => {
  let lastError;
  for (const url of urls) {
    try {
      const response = await fetch(url, options);
      if (!response.ok) {
        throw new Error(`Request failed with status ${response.status}`);
      }
      return response;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("Unable to fetch data.");
};

const parseWikipediaCompanies = (html) => {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const table =
    doc.querySelector("#constituents") ||
    doc.querySelector(".wikitable");

  if (!table) {
    return [];
  }

  const rows = Array.from(table.querySelectorAll("tbody tr"));
  return rows
    .map((row) => row.querySelectorAll("td"))
    .filter((cells) => cells.length >= 4)
    .map((cells) => ({
      symbol: cells[0].textContent.trim(),
      name: cells[1].textContent.trim(),
      industry: cells[3].textContent.trim(),
    }))
    .filter((company) => company.symbol && company.name);
};

const formatChange = (change, percent) => {
  if (change === null || percent === null) {
    return "--";
  }
  const sign = change > 0 ? "+" : change < 0 ? "" : "";
  return `${sign}${change.toFixed(2)} (${percentFormatter.format(percent / 100)})`;
};

const renderIndustrySections = () => {
  DASHBOARD.innerHTML = "";
  tilesBySymbol.clear();
  industrySections.clear();

  const grouped = companies.reduce((accumulator, company) => {
    const industry = company.industry || "Other";
    if (!accumulator[industry]) {
      accumulator[industry] = [];
    }
    accumulator[industry].push(company);
    return accumulator;
  }, {});

  Object.entries(grouped)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([industry, list]) => {
      const section = INDUSTRY_TEMPLATE.content.cloneNode(true);
      const sectionRoot = section.querySelector(".industry-section");
      section.querySelector(".industry-name").textContent = industry;
      section.querySelector(
        ".industry-count"
      ).textContent = `${list.length} companies`;

      const grid = section.querySelector(".industry-grid");

      list.sort(sortByName).forEach((company) => {
        const tile = COMPANY_TEMPLATE.content.cloneNode(true);
        const tileRoot = tile.querySelector(".tile");

        tile.querySelector(".company-name").textContent = company.name;
        tile.querySelector(".company-symbol").textContent = company.symbol;

        tilesBySymbol.set(company.symbol, tileRoot);
        grid.appendChild(tile);
      });

      industrySections.set(industry, sectionRoot);
      DASHBOARD.appendChild(section);
    });
};

const updateTile = (symbol, quote) => {
  const tile = tilesBySymbol.get(symbol);
  if (!tile) {
    return;
  }
  const priceNode = tile.querySelector(".price");
  const changeNode = tile.querySelector(".change");
  const trendNode = tile.querySelector(".trend");

  if (!quote) {
    priceNode.textContent = "—";
    changeNode.textContent = "Awaiting update";
    trendNode.textContent = "●";
    tile.classList.remove("up", "down");
    tile.classList.add("flat");
    return;
  }

  const { price, change, percent } = quote;
  priceNode.textContent = numberFormatter.format(price);
  changeNode.textContent = formatChange(change, percent);

  tile.classList.remove("up", "down", "flat");
  if (change > 0) {
    trendNode.textContent = "▲";
    tile.classList.add("up");
  } else if (change < 0) {
    trendNode.textContent = "▼";
    tile.classList.add("down");
  } else {
    trendNode.textContent = "●";
    tile.classList.add("flat");
  }
};

const updateAllTiles = () => {
  tilesBySymbol.forEach((_tile, symbol) => {
    updateTile(symbol, latestQuotes.get(symbol));
  });
};

const updateLastRefresh = (date = new Date()) => {
  LAST_REFRESH.textContent = date.toLocaleString();
};

const fetchCompanies = async () => {
  const response = await fetchWithFallback(COMPANY_SOURCES);
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("text/html")) {
    const html = await response.text();
    const parsedCompanies = parseWikipediaCompanies(html);
    if (parsedCompanies.length === 0) {
      throw new Error("Unable to parse Wikipedia data.");
    }
    companies = parsedCompanies;
    return;
  }
  const data = await response.json();
  companies = data.map((company) => ({
    name: company.Name,
    symbol: company.Symbol,
    industry: company["GICS Sub-Industry"] || company["GICS Sector"],
  }));
};

const fetchQuoteBatch = async (symbols) => {
  const requestUrl = `${QUOTE_ENDPOINT}${symbols.join(",")}`;
  const response = await fetchWithFallback(
    QUOTE_SOURCES.map((builder) => builder(requestUrl))
  );
  const data = await response.json();
  const results = data?.quoteResponse?.result ?? [];
  results.forEach((quote) => {
    latestQuotes.set(quote.symbol, {
      price: quote.regularMarketPrice ?? 0,
      change: quote.regularMarketChange ?? 0,
      percent: quote.regularMarketChangePercent ?? 0,
    });
  });
};

const refreshQuotes = async () => {
  if (companies.length === 0) {
    return;
  }

  try {
    const symbols = companies.map((company) => company.symbol);
    const batches = [];
    for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
      batches.push(symbols.slice(i, i + BATCH_SIZE));
    }

    for (const batch of batches) {
      await fetchQuoteBatch(batch);
    }

    updateAllTiles();
    updateLastRefresh();
    STATUS_MESSAGE.textContent = "Live";
  } catch (error) {
    console.error(error);
    STATUS_MESSAGE.textContent = "Live data unavailable. Retrying…";
  }
};

const applySearch = (value) => {
  const query = value.trim().toLowerCase();

  industrySections.forEach((section) => {
    const tiles = Array.from(section.querySelectorAll(".tile"));
    let visibleTiles = 0;

    tiles.forEach((tile) => {
      const name = tile.querySelector(".company-name").textContent.toLowerCase();
      const symbol = tile
        .querySelector(".company-symbol")
        .textContent.toLowerCase();
      const matches = name.includes(query) || symbol.includes(query);
      tile.style.display = matches ? "flex" : "none";
      if (matches) {
        visibleTiles += 1;
      }
    });

    section.style.display = visibleTiles ? "block" : "none";
  });
};

const startDashboard = async () => {
  try {
    STATUS_MESSAGE.textContent = "Loading companies…";
    await fetchCompanies();
    hideEmptyState();
    renderIndustrySections();
    updateAllTiles();
    STATUS_MESSAGE.textContent = "Loading live quotes…";
    await refreshQuotes();
    STATUS_MESSAGE.textContent = "Live";
    setInterval(refreshQuotes, UPDATE_INTERVAL_MS);
  } catch (error) {
    console.error(error);
    STATUS_MESSAGE.textContent =
      "Unable to load live data. Check your connection.";
    showEmptyState(
      "We couldn't load the S&P 500 list. Please make sure you are serving this page from a local web server and that your network can reach the data sources."
    );
  }
};

SEARCH.addEventListener("input", (event) => {
  applySearch(event.target.value);
});

startDashboard();
