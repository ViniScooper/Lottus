import React, { useContext, useState, useEffect } from 'react';
import { ConfigContext } from '../context/ConfigContext';
import './Hero.css';

const FALLBACK_HERO_IMAGE = '/images/crochet_bag_1773664603233.png';

const Hero = () => {
  const { config, loadingConfig } = useContext(ConfigContext);
  const [imgLoaded, setImgLoaded] = useState(false);

  const title = config?.hero_title || 'A elegância do crochê em cada detalhe.';
  const subtitle = config?.hero_subtitle || 'CROCHÊ COM CARINHA DE BRASILIDADE';
  const description = config?.hero_description || 'Peças exclusivas, artesanais e pensadas para trazer conforto e estilo ao seu dia a dia. Conheça a nossa coleção Lottus.';

  // Não carrega o fallback enquanto a config ainda está sendo buscada (evita flash da imagem antiga)
  const heroImage = loadingConfig
    ? null
    : (config?.hero_image || FALLBACK_HERO_IMAGE);

  useEffect(() => {
    setImgLoaded(false);
  }, [heroImage]);

  const fadeStyle = {
    opacity: loadingConfig ? 0 : 1,
    transition: 'opacity 0.4s ease'
  };

  return (
    <section id="home" className="hero" style={fadeStyle}>
      <div className="container hero-container">
        <div className="hero-content" data-aos="fade-right">
          <span className="hero-subtitle">{subtitle}</span>
          <h2 className="hero-title">{title}</h2>
          <p className="hero-description">
            {description}
          </p>
          <div className="hero-btns">
            <a href="#products" className="btn btn-primary">Ver Coleção</a>
            <a href="#contact" className="btn btn-outline">Falar Conosco</a>
          </div>
        </div>
        <div className="hero-image" data-aos="fade-left">
          <div
            className="image-wrapper"
            style={{
              minHeight: imgLoaded ? undefined : '360px',
              backgroundColor: 'rgba(237, 237, 203, 0.5)',
            }}
          >
            {heroImage && (
              <img
                key={heroImage}
                src={heroImage}
                alt="Lottus Crochet Bag"
                onLoad={() => setImgLoaded(true)}
                onError={(e) => {
                  if (e.currentTarget.src.indexOf(FALLBACK_HERO_IMAGE) === -1) {
                    e.currentTarget.src = FALLBACK_HERO_IMAGE;
                  }
                  setImgLoaded(true);
                }}
                style={{
                  opacity: imgLoaded ? 1 : 0,
                  transition: 'opacity 0.35s ease',
                }}
              />
            )}
            <div className="image-badge">Handmade</div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default Hero;
