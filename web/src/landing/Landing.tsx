import { Fragment, useEffect, type CSSProperties } from "react";
import {
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  Bell,
  ChevronDown,
  ChevronRight,
  Earth,
  LocateFixed,
  Plane,
  PlaneLanding,
  Route,
  Share,
  Smartphone,
  Star,
  TriangleAlert,
  X,
} from "lucide-react";
import { AskPill, GlassDock, GlassSurface, type DockItem } from "@/components/ui/liquid-glass";
import { navStore, useStoryNav } from "./nav-store";
import { startStory } from "./story-engine";
import "./landing.css";

/** CSS custom properties in inline styles. */
const vars = (v: Record<string, string | number>) => v as CSSProperties;

/** The aircraft glyph the app uses (lucide's plane is a different shape). */
function Aircraft(props: { className?: string; id?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" />
    </svg>
  );
}

const DOCK: DockItem[] = [
  { id: "route", href: "#routes", label: "Routes", icon: Route },
  { id: "airport", href: "#airports", label: "Airports", icon: PlaneLanding },
  { id: "alerts", href: "#alerts", label: "Alerts", icon: Bell },
  { id: "sky", href: "#sky", label: "Whole sky", short: "Sky", icon: Earth },
  { id: "demo", href: "#app", label: "The app", short: "App", icon: Smartphone },
  { id: "plans", href: "#plans", label: "Plans", icon: BadgeCheck },
];

/** The ask pill always offers the question the next scene answers. */
const NEXT: Record<string, { prompt: string; href: string; hint: string; up?: boolean }> = {
  hero: { prompt: "Where is BAW12 going?", href: "#routes", hint: "Go to Routes" },
  route: { prompt: "What’s landing at JFK?", href: "#airports", hint: "Go to Airports" },
  airport: { prompt: "Tell me when BAW117 takes off", href: "#alerts", hint: "Go to Alerts" },
  alerts: { prompt: "Can I see military jets too?", href: "#sky", hint: "Go to the whole sky" },
  sky: { prompt: "Is it on my phone?", href: "#app", hint: "Go to the app" },
  demo: { prompt: "What does Pro add?", href: "#plans", hint: "Go to Plans" },
  plans: { prompt: "Back to the live globe", href: "#top", hint: "Back to the top", up: true },
};

function TopBar() {
  const { scene } = useStoryNav();
  const next = NEXT[scene] ?? NEXT.hero;
  return (
    <header className="lg-top">
      <GlassSurface variant="bar" className="lg-top-bar">
        <a className="lg-brand" href="#top" aria-label="Planetracker, back to top">
          <span className="lg-logo" aria-hidden="true">
            <Plane />
          </span>
          <span>
            <strong>PLANETRACKER</strong>
            <small>Live flight tracker</small>
          </span>
        </a>
        <AskPill prompt={next.prompt} href={next.href} hint={next.hint} icon={Plane} trailing={next.up ? ArrowUp : ArrowDown} />
        <div className="lg-top-end">
          <span className="lg-status glass-inner">
            <i aria-hidden="true" />
            <span>
              Coming soon<span className="lg-status-long"> to iPhone</span>
            </span>
          </span>
        </div>
      </GlassSurface>
    </header>
  );
}

function Docks() {
  const { scene, visible } = useStoryNav();
  const active = scene === "hero" ? null : scene;
  return (
    <>
      <GlassDock items={DOCK} active={active} visible={visible} orientation="vertical" label="Sections" />
      <GlassDock items={DOCK} active={active} visible={visible} orientation="horizontal" label="Sections" />
    </>
  );
}

export default function Landing() {
  useEffect(() => startStory({ onNav: navStore.set }), []);

  return (
    <>
      {/* The live globe: the app's own engine, fixed behind the whole page. */}
      <div id="globe" aria-hidden="true" />
      <div id="veil" aria-hidden="true" />

      <TopBar />
      <Docks />

      <main>
        {/*
          The story: one pinned stage. Scrolling moves the camera between scenes
          and plays each panel in and out; nothing scrolls past half-seen.
        */}
        <section className="story" id="story">
          <span className="anchor" id="top" data-at="hero" />
          <span className="anchor" id="routes" data-at="route" />
          <span className="anchor" id="airports" data-at="airport" />
          <span className="anchor" id="alerts" data-at="alerts" />
          <span className="anchor" id="sky" data-at="sky" />
          <span className="anchor" id="app" data-at="demo" />

          <div className="stage">
            <Hero />
            <Routes />
            <Airports />
            <Alerts />
            <Sky />
            <TheApp />
          </div>
        </section>

        <Plans />
      </main>

      <Footer />
    </>
  );
}

function Hero() {
  const words = ["Every", "aircraft", "in", "the", "sky,", "live."];
  return (
    <div className="panel p-hero show live" data-panel="hero">
      <div className="hero-copy">
        <h1 aria-label="Every aircraft in the sky, live.">
          {words.map((w, i) => (
            <Fragment key={w}>
              <span className="w" aria-hidden="true">
                <span className={i === words.length - 1 ? "wi accent" : "wi"} style={vars({ "--i": i })}>
                  {w}
                </span>
              </span>{" "}
            </Fragment>
          ))}
        </h1>
        <div className="hero-sub">
          <p className="lede rise" style={vars({ "--d": "700ms" })}>
            Watch airliners, private jets and military flights cross a real satellite Earth, with day and night where they
            are right now. Tap any plane to see where it’s going.
          </p>
          <div className="cta rise" style={vars({ "--d": "850ms" })}>
            <a className="btn btn-primary" href="#plans">
              See plans
            </a>
            <a className="btn btn-quiet" href="#routes">
              How it works
              <ChevronDown aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
      <div className="scroll-cue" aria-hidden="true">
        <span>Scroll</span>
        <i />
      </div>
    </div>
  );
}

function ChapterCopy({ eyebrow, title, body }: { eyebrow: string; title: string; body: string }) {
  return (
    <GlassSurface className="ch-copy">
      <p className="eyebrow">{eyebrow}</p>
      <h2 data-rise>{title}</h2>
      <p data-lit>{body}</p>
    </GlassSurface>
  );
}

function Routes() {
  return (
    <div className="panel p-ch" data-panel="route">
      <ChapterCopy
        eyebrow="01 · Routes"
        title="Know where any flight is going"
        body="Tap a plane for its route, how far it has left and when it lands. Altitude, speed and aircraft type update as it flies."
      />
      <div className="ch-demo">
        <GlassSurface as="article" className="fcard" aria-label="Flight card example">
          <header className="fc-head">
            <div>
              <h3 id="fc-cs">BAW12</h3>
              <p className="fc-sub">
                <i style={{ background: "var(--c-air)" }} />
                <span>British Airways · A388</span>
              </p>
            </div>
            <span className="icon-btn glass-inner" aria-hidden="true">
              <Share />
            </span>
            <span className="icon-btn glass-inner" aria-hidden="true">
              <X />
            </span>
          </header>
          <div className="fc-route">
            <div className="ep">
              <b>SIN</b>
              <span>Singapore ›</span>
            </div>
            <div className="track">
              <i className="fill" id="fc-fill" />
              <Aircraft className="plane" id="fc-plane" />
            </div>
            <div className="ep end">
              <b>LHR</b>
              <span>London ›</span>
            </div>
          </div>
          <p className="fc-meta">
            <span id="fc-left">— km to go</span>
            <span className="link">Show on map</span>
          </p>
          <dl className="stats">
            <div>
              <dt>Altitude</dt>
              <dd id="fc-alt">—</dd>
            </div>
            <div>
              <dt>Speed</dt>
              <dd id="fc-gs">—</dd>
            </div>
            <div>
              <dt>Heading</dt>
              <dd id="fc-trk">—</dd>
            </div>
            <div>
              <dt>Type</dt>
              <dd>A388</dd>
            </div>
            <div>
              <dt>Registration</dt>
              <dd>G-XLED</dd>
            </div>
            <div>
              <dt>Squawk</dt>
              <dd>2643</dd>
            </div>
          </dl>
          <div className="actions">
            <button className="btn btn-primary" type="button" data-follow>
              <Star aria-hidden="true" />
              <span>Follow</span>
            </button>
            <button className="btn btn-quiet" type="button" data-toggle="Tracking|Track">
              <LocateFixed aria-hidden="true" />
              <span>Track</span>
            </button>
          </div>
        </GlassSurface>
      </div>
    </div>
  );
}

function Airports() {
  return (
    <div className="panel p-ch" data-panel="airport">
      <ChapterCopy
        eyebrow="02 · Airports"
        title="Every airport, live"
        body="Tap an airport for arrivals, departures, aircraft on the ground and the weather right now."
      />
      <div className="ch-demo">
        <GlassSurface as="article" className="board" aria-label="Airport board example">
          <header className="bd-head">
            <div>
              <h3>JFK · KJFK</h3>
              <p>New York · John F. Kennedy International</p>
            </div>
            <span className="icon-btn glass-inner" aria-hidden="true">
              <X />
            </span>
          </header>
          <p className="wx glass-inner">
            <span>6°C · Wind 300° 14 kt · Visibility 10+ mi</span>
            <em>VFR</em>
          </p>
          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected="true" data-tab="arr">
              Arrivals <span id="bd-arr-n">0</span>
            </button>
            <button type="button" role="tab" aria-selected="false" data-tab="dep">
              Departures <span id="bd-dep-n">0</span>
            </button>
          </div>
          <ul className="rows" id="bd-rows" />
        </GlassSurface>
      </div>
    </div>
  );
}

function Alerts() {
  return (
    <div className="panel p-ch" data-panel="alerts">
      <ChapterCopy
        eyebrow="03 · Alerts"
        title="Hear the moment it moves"
        body="Follow a flight and Planetracker tells you the minute it takes off or lands. No refreshing, no checking."
      />
      <div className="ch-demo">
        <GlassSurface className="toast">
          <span className="t-icon">
            <Bell aria-hidden="true" />
          </span>
          <div>
            <b>BAW117 took off from London Heathrow</b>
            <span id="al-body">Climbing toward New York</span>
          </div>
          <ChevronRight className="chev" aria-hidden="true" />
        </GlassSurface>
        <GlassSurface className="following">
          <div>
            <b>Following 3 flights</b>
            <span>Take-off and landing alerts are on</span>
          </div>
          <span className="pill-on">On</span>
        </GlassSurface>
      </div>
    </div>
  );
}

function Sky() {
  const classes: [string, string][] = [
    ["var(--c-air)", "Airliners"],
    ["var(--c-priv)", "Private jets"],
    ["var(--c-mil)", "Military"],
    ["var(--c-ga)", "General aviation"],
  ];
  return (
    <div className="panel p-ch" data-panel="sky">
      <ChapterCopy
        eyebrow="04 · Free for everyone"
        title="The whole sky, nothing hidden"
        body="Airliners, private jets and military aircraft are all on the map, for free. Emergencies show up in red the moment an aircraft squawks one."
      />
      <div className="ch-demo">
        <ul className="legend">
          {classes.map(([color, label]) => (
            <li className="glass glass-chip" key={label}>
              <i style={{ background: color }} />
              {label}
            </li>
          ))}
        </ul>
        <div className="emergency">
          <TriangleAlert aria-hidden="true" />
          <span>
            <b>Squawk 7700</b> · General emergency
          </span>
        </div>
      </div>
    </div>
  );
}

function TheApp() {
  return (
    <div className="panel p-app" data-panel="demo">
      <GlassSurface className="app-copy">
        <p className="eyebrow">The app</p>
        <h2 data-rise>The same globe, in your pocket</h2>
        <p data-lit>Built for iPhone. No account to make, no ads. Open it and the sky is already moving.</p>
        <ol className="steps">
          <li className="on">
            <b>Open it</b>
            <span>Live traffic, every callsign labelled</span>
          </li>
          <li>
            <b>Tap a plane</b>
            <span>Its route, altitude and arrival time</span>
          </li>
        </ol>
      </GlassSurface>
      <div className="app-scene">
        <div className="phone-wrap" data-phone>
          <div className="phone">
            <div className="screen">
              <img
                className="s1"
                src="app-sky.jpg"
                width={375}
                height={812}
                alt="Planetracker on iPhone: live air traffic over New York at night, each aircraft labelled with its callsign."
              />
              <img
                className="s2"
                src="app-flight.jpg"
                width={375}
                height={812}
                loading="lazy"
                alt="Planetracker on iPhone: a British Airways A380 flying Singapore to London, its route drawn across the globe, with altitude, speed and arrival time in a card below."
              />
            </div>
          </div>
          <span className="chip glass glass-chip" data-set="a" data-z="160" style={vars({ "--x": "-4%", "--y": "30%" })}>
            New York, live
          </span>
          <span className="chip glass glass-chip" data-set="a" data-z="90" style={vars({ "--x": "104%", "--y": "62%" })}>
            A callsign on every aircraft
          </span>
          <span className="chip glass glass-chip" data-set="b" data-z="140" style={vars({ "--x": "-6%", "--y": "22%" })}>
            Singapore → London
          </span>
          <span className="chip glass glass-chip" data-set="b" data-z="220" style={vars({ "--x": "106%", "--y": "48%" })}>
            <b>38,000 ft</b> · 468 kt
          </span>
          <span className="chip glass glass-chip" data-set="b" data-z="90" style={vars({ "--x": "2%", "--y": "76%" })}>
            Arrives in 1 h 54 min
          </span>
        </div>
      </div>
    </div>
  );
}

function Plans() {
  return (
    <section className="plans-sec" id="plans">
      <div className="plans-head">
        <p className="eyebrow">Plans</p>
        <h2>Free, or Pro for following closely</h2>
        <p data-lit>The live sky is free for everyone. Pro removes the limits on following it.</p>
      </div>
      <div className="plans">
        <div className="plan-wrap">
          <GlassSurface as="article" className="plan" data-tilt>
            <p className="p-name">Free</p>
            <p className="p-price">$0</p>
            <p className="p-alt">Forever</p>
            <ul>
              <li>
                Live globe, every aircraft <span>✓</span>
              </li>
              <li>
                Military and private jets <span>✓</span>
              </li>
              <li>
                Routes, airports and weather <span>✓</span>
              </li>
              <li>
                Watchlist <span>3 aircraft</span>
              </li>
              <li>
                Take-off and landing alerts <span>3 aircraft</span>
              </li>
            </ul>
          </GlassSurface>
        </div>
        <div className="plan-wrap">
          <GlassSurface as="article" className="plan pro" data-tilt>
            <p className="p-name">Pro</p>
            <p className="p-price">
              $49.99<small> / year</small>
            </p>
            <p className="p-alt">14 days free, or $6.99 a month</p>
            <ul>
              <li>
                Everything in Free <span>✓</span>
              </li>
              <li>
                Watchlist <span>Unlimited</span>
              </li>
              <li>
                Take-off and landing alerts <span>Unlimited</span>
              </li>
              <li>
                Traffic filters <span>✓</span>
              </li>
              <li>
                CO₂ estimate per flight <span>✓</span>
              </li>
            </ul>
          </GlassSurface>
        </div>
      </div>
      <p className="fine">
        Subscriptions are billed to your Apple ID and renew automatically unless cancelled at least 24 hours before the
        period ends. The yearly plan starts with a 14-day free trial. Manage or cancel any time in your App Store account
        settings.
      </p>
    </section>
  );
}

function Footer() {
  return (
    <footer className="foot">
      <nav>
        <a href="privacy.html">Privacy Policy</a>
        <a href="terms.html">Terms of Use</a>
      </nav>
      <p>The aircraft on this page are simulated so it works anywhere. In the app, every aircraft is live.</p>
      <p>
        Flight data in the app from community ADS-B networks (<a href="https://adsb.lol">adsb.lol</a>,{" "}
        <a href="https://adsb.fi">adsb.fi</a>, <a href="https://airplanes.live">airplanes.live</a>). Routes from Virtual
        Radar Server standing data. Weather from <a href="https://aviationweather.gov">aviationweather.gov</a>. Imagery:
        NASA Blue Marble and Black Marble (GIBS); © Esri, Maxar, Earthstar Geographics. Map labels ©{" "}
        <a href="https://openfreemap.org">OpenFreeMap</a>, © <a href="https://www.openmaptiles.org/">OpenMapTiles</a>, ©{" "}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors. Not for navigation or any
        safety-critical use.
      </p>
    </footer>
  );
}
