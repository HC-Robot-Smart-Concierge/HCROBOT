import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, ChevronDown, Download, Globe, Menu, X } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import { Features, Hero, HomeDialog, Introduction } from './HomeMedia';
import { HardwareTower } from './HardwareTower';
import { HOME_COPY } from './homeCopy';
import './landing.css';

const SECTIONS = ['overview', 'hardware', 'about', 'policy'];

function Wordmark() {
  return (
    <span className="home-wordmark">
      <img src="/hc-robot-logo.png" alt="" width="352" height="352" />
      HC-ROBOT
    </span>
  );
}

export const LandingHomePage = ({ currentUser, isRobot, onNavigateToLogin, onNavigateToRobotDisplay }) => {
  const { language, setLanguage } = useLanguage();
  const { canInstall, isStandalone, promptInstall } = usePwaInstall();
  const copy = HOME_COPY[language] || HOME_COPY.VI;
  const page = useRef(null);
  const menuButton = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [current, setCurrent] = useState('overview');
  const [filmStart, setFilmStart] = useState(null);
  const [guideOpen, setGuideOpen] = useState(false);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'RORA | HC-ROBOT';
    return () => { document.title = previousTitle; };
  }, []);

  useEffect(() => {
    const container = page.current;
    const sections = SECTIONS.map(id => container.querySelector('#' + id));
    function updateHeader() {
      const { scrollTop, clientHeight, scrollHeight } = container;
      setScrolled(scrollTop > 24);
      const atEnd = scrollTop + clientHeight >= scrollHeight - 2;
      const visible = sections.filter(el => el.getBoundingClientRect().top <= clientHeight * 0.32);
      setCurrent(atEnd ? 'policy' : visible.at(-1)?.id || 'overview');
    }
    updateHeader();
    container.addEventListener('scroll', updateHeader, { passive: true });
    window.addEventListener('resize', updateHeader);
    return () => {
      container.removeEventListener('scroll', updateHeader);
      window.removeEventListener('resize', updateHeader);
    };
  }, []);

  function goTo(id) {
    if (menuOpen) menuButton.current.focus();
    setMenuOpen(false);
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }

  async function install() {
    if (menuOpen) menuButton.current.focus();
    setMenuOpen(false);
    if (!isStandalone && canInstall) {
      try {
        if (await promptInstall()) return;
      } catch {
        // Some browsers expose the install event only once.
      }
    }
    setGuideOpen(true);
  }

  const getApp = (
    <button className="home-install" onClick={install}>
      <Download size={17} aria-hidden />{isStandalone ? copy.appInstalledNav : copy.downloadAppNav}
    </button>
  );

  return (
    <div className="home-page custom-scrollbar" ref={page}>
      <header className={`home-header ${scrolled || menuOpen ? 'home-solid' : ''}`}
        onKeyDown={e => {
          if (e.key === 'Escape' && menuOpen) {
            setMenuOpen(false);
            menuButton.current.focus();
          }
        }}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMenuOpen(false); }}>
        <div className="home-wrap home-header-inner">
          <button onClick={() => goTo('overview')}><Wordmark /></button>
          <button className="home-menu" aria-label={copy.menu} aria-expanded={menuOpen}
            aria-controls="home-nav" ref={menuButton} onClick={() => setMenuOpen(!menuOpen)}>
            {menuOpen ? <X /> : <Menu />}
          </button>
          <nav id="home-nav" className={menuOpen ? 'is-open' : ''} aria-label={copy.menu}>
            {SECTIONS.map((id, i) => (
              <button key={id} onClick={() => goTo(id)} aria-current={current === id ? 'location' : undefined}>
                {copy.nav[i]}
              </button>
            ))}
            {getApp}
          </nav>
          <div className="home-tools">
            <label className="home-locale">
              <Globe size={17} aria-hidden />{language}<ChevronDown size={13} aria-hidden />
              <select value={language} aria-label={copy.language} onChange={e => setLanguage(e.target.value)}>
                <option value="EN">English</option>
                <option value="VI">Tiếng Việt</option>
              </select>
            </label>
            {getApp}
            <button className="home-login" onClick={currentUser && isRobot ? onNavigateToRobotDisplay : onNavigateToLogin}>
              <span>{currentUser?.full_name || currentUser?.name || copy.loginNav}</span>
              <ArrowUpRight size={17} aria-hidden />
            </button>
          </div>
        </div>
      </header>
      <main onClick={() => setMenuOpen(false)}>
        <Hero copy={copy} onPlay={setFilmStart} onExplore={() => goTo('hardware')}
          suspended={filmStart !== null || guideOpen || menuOpen} />
        <HardwareTower label={copy.assemblyAlt} parts={copy.parts} />
        <Features copy={copy} onPlay={setFilmStart} />
        <section className="home-policy" id="policy">
          <div className="home-wrap">
            <p className="home-kicker">{copy.policyEyebrow}</p>
            <h2>{copy.policyHeading}</h2>
            <div>
              {copy.policies.map(item => (
                <div key={item.title}><h3>{item.title}</h3><p>{item.desc}</p></div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <div className="home-wrap">
          <Wordmark />
          <p>{copy.footerSub}</p>
          <button onClick={() => goTo('overview')}>{copy.backToTop}<ArrowUp size={16} /></button>
        </div>
      </footer>

      {filmStart !== null && (
        <Introduction copy={copy} language={language} start={filmStart} onClose={() => setFilmStart(null)} />
      )}
      {guideOpen && (
        <HomeDialog title={copy.pwaModalTitle} closeLabel={copy.pwaModalClose} onClose={() => setGuideOpen(false)}>
          {isStandalone ? <p>{copy.pwaInstalledMsg}</p> : (
            <>
              <p>{copy.pwaGuideIntro}</p>
              <ul>{copy.pwaSteps.map(step => <li key={step}>{step}</li>)}</ul>
            </>
          )}
          <button onClick={() => setGuideOpen(false)}>{copy.pwaModalClose}</button>
        </HomeDialog>
      )}
    </div>
  );
};
