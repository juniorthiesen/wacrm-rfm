import { describe, expect, it } from 'vitest';
import { friendlyMessagePreview } from './preview';

describe('friendlyMessagePreview', () => {
  it('traduz marcador de modelo com nome', () => {
    expect(friendlyMessagePreview('[template:promo_sutia]', 'pt-BR')).toBe(
      '📋 Modelo: promo_sutia'
    );
    expect(friendlyMessagePreview('[template:promo_sutia]', 'en')).toBe(
      '📋 Template: promo_sutia'
    );
  });

  it('traduz marcadores de mídia', () => {
    expect(friendlyMessagePreview('[sticker]', 'pt-BR')).toBe('😊 Figurinha');
    expect(friendlyMessagePreview('[image]', 'pt-BR')).toBe('📷 Foto');
    expect(friendlyMessagePreview('[image]', 'en')).toBe('📷 Photo');
    expect(friendlyMessagePreview('[location]', 'pt-BR')).toBe(
      '📍 Localização'
    );
  });

  it('normaliza rótulo antigo já gravado', () => {
    expect(friendlyMessagePreview('😊 Sticker', 'pt-BR')).toBe('😊 Figurinha');
    expect(friendlyMessagePreview('📷 Imagem', 'en')).toBe('📷 Photo');
  });

  it('não vaza marcador desconhecido', () => {
    expect(friendlyMessagePreview('[unknown_type]', 'pt-BR')).toBe(
      '💬 Mensagem'
    );
  });

  it('texto de verdade passa intacto', () => {
    expect(friendlyMessagePreview('Oi, tudo bem?', 'pt-BR')).toBe(
      'Oi, tudo bem?'
    );
    expect(friendlyMessagePreview('[promoção] hoje', 'pt-BR')).toBe(
      '[promoção] hoje'
    );
    expect(friendlyMessagePreview('', 'pt-BR')).toBe('');
    expect(friendlyMessagePreview(null, 'pt-BR')).toBe('');
  });
});
