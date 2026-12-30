import { describe, expect, it } from 'vitest';
import type { Kind } from '../../src/schema.ts';
import {
  FIRST_YEAR_ON_A_PHOTO,
  LATEST_YEAR,
  yearsFromFreeText,
  yearsFromIsoRange,
  yearsFromRijksDate,
  yearsWithoutTypingError,
} from '../../src/rules/dates.ts';

describe('yearsFromIsoRange', () => {
  it('takes the years of begin and end', () => {
    expect(yearsFromIsoRange('1894-01-01', '1894-12-31')).toEqual({ yearFrom: 1894, yearTo: 1894 });
    expect(yearsFromIsoRange('1880-01-01', '1895-12-31')).toEqual({ yearFrom: 1880, yearTo: 1895 });
    expect(yearsFromIsoRange('1069-07-01', '1069-12-31')).toEqual({ yearFrom: 1069, yearTo: 1069 });
  });

  it('is undated without values', () => {
    expect(yearsFromIsoRange(undefined, undefined)).toEqual({});
    expect(yearsFromIsoRange('', '')).toEqual({});
    expect(yearsFromIsoRange('geen datum', '?')).toEqual({});
  });

  it('drops the placeholder begin year 4712 and uses the end for both', () => {
    expect(yearsFromIsoRange('4712-01-01', '1900-12-31')).toEqual({ yearFrom: 1900, yearTo: 1900 });
  });

  it('drops the placeholder end year 9999 and uses the begin for both', () => {
    expect(yearsFromIsoRange('1850-01-01', '9999-12-31')).toEqual({ yearFrom: 1850, yearTo: 1850 });
  });

  it('never returns a placeholder or impossible year', () => {
    expect(yearsFromIsoRange('4712-01-01', '9999-12-31')).toEqual({});
    expect(yearsFromIsoRange('4712-01-01', '4712-12-31')).toEqual({});
    expect(yearsFromIsoRange('4712-01-01', undefined)).toEqual({});
    expect(yearsFromIsoRange('9999-01-01', '1900-12-31')).toEqual({ yearFrom: 1900, yearTo: 1900 });
    expect(yearsFromIsoRange('0000-01-01', '1900-12-31')).toEqual({ yearFrom: 1900, yearTo: 1900 });
    expect(yearsFromIsoRange('2150-01-01', '2150-12-31')).toEqual({});
    expect(yearsFromIsoRange(`${LATEST_YEAR + 1}-01-01`, `${LATEST_YEAR + 1}-12-31`)).toEqual({});
    expect(yearsFromIsoRange(`${LATEST_YEAR}-01-01`, `${LATEST_YEAR}-12-31`)).toEqual({ yearFrom: LATEST_YEAR, yearTo: LATEST_YEAR });
  });

  it('is undated when begin lies after end', () => {
    expect(yearsFromIsoRange('1900-01-01', '1890-12-31')).toEqual({});
    expect(yearsFromIsoRange('1900-12-31', '1900-01-01')).toEqual({});
  });

  it('uses the one side that is there', () => {
    expect(yearsFromIsoRange('1894-01-01', undefined)).toEqual({ yearFrom: 1894, yearTo: 1894 });
    expect(yearsFromIsoRange(undefined, '1901-05-05')).toEqual({ yearFrom: 1901, yearTo: 1901 });
    expect(yearsFromIsoRange('geen datum', '1901-05-05')).toEqual({ yearFrom: 1901, yearTo: 1901 });
  });

  it('reads a bare year, a year and month, and a date with a time', () => {
    expect(yearsFromIsoRange('1894', '1896')).toEqual({ yearFrom: 1894, yearTo: 1896 });
    expect(yearsFromIsoRange('1894-03', '1894-05')).toEqual({ yearFrom: 1894, yearTo: 1894 });
    expect(yearsFromIsoRange('1894-01-01T00:00:00Z', '1894-12-31T23:59:59Z')).toEqual({ yearFrom: 1894, yearTo: 1894 });
    expect(yearsFromIsoRange(' 1894-01-01 ', ' 1894-12-31 ')).toEqual({ yearFrom: 1894, yearTo: 1894 });
  });

  it('does not read a number that is no date', () => {
    expect(yearsFromIsoRange('18940101', '18941231')).toEqual({});
    expect(yearsFromIsoRange('1894-1-1', '189')).toEqual({});
    expect(yearsFromIsoRange('1894-13-01', '1894-12-32')).toEqual({});
  });
});

describe('yearsFromRijksDate', () => {
  const one = (text: string) => yearsFromRijksDate([text]);

  it('reads the values of the plan', () => {
    expect(one('ca. 1825')).toEqual({ yearFrom: 1820, yearTo: 1830 });
    expect(one('1796 - 1849')).toEqual({ yearFrom: 1796, yearTo: 1849 });
    expect(one('na 1675')).toEqual({ yearFrom: 1675, yearTo: 1700 });
    expect(one('voor 1611')).toEqual({ yearFrom: 1586, yearTo: 1611 });
    expect(one('in of na 1837 - in of voor 1850')).toEqual({ yearFrom: 1837, yearTo: 1850 });
    expect(yearsFromRijksDate(['1657', '1694 - 1706'])).toEqual({ yearFrom: 1657, yearTo: 1706 });
    expect(one('1892-03')).toEqual({ yearFrom: 1892, yearTo: 1892 });
  });

  it('reads a single year, month or day', () => {
    expect(one('1816')).toEqual({ yearFrom: 1816, yearTo: 1816 });
    expect(one('1849-08-02')).toEqual({ yearFrom: 1849, yearTo: 1849 });
    expect(one('  1816 ')).toEqual({ yearFrom: 1816, yearTo: 1816 });
  });

  it('reads ranges of years, months and days', () => {
    expect(one('1769-01-29 - 1769-01-30')).toEqual({ yearFrom: 1769, yearTo: 1769 });
    expect(one('1804-05 - 1904-05')).toEqual({ yearFrom: 1804, yearTo: 1904 });
    expect(one('1880 - 1888-01-15')).toEqual({ yearFrom: 1880, yearTo: 1888 });
  });

  it('widens "ca." by five years on the side it stands', () => {
    expect(one('ca. 1927-07')).toEqual({ yearFrom: 1922, yearTo: 1932 });
    expect(one('ca. 1817-10-19')).toEqual({ yearFrom: 1812, yearTo: 1822 });
    expect(one('ca. 1780 - ca. 1835')).toEqual({ yearFrom: 1775, yearTo: 1840 });
    expect(one('ca. 1770 - 1783')).toEqual({ yearFrom: 1765, yearTo: 1783 });
    expect(one('1805 - ca. 1848')).toEqual({ yearFrom: 1805, yearTo: 1853 });
  });

  it('reads "after" as 25 years on and "before" as 25 years back', () => {
    expect(one('in of na 1751')).toEqual({ yearFrom: 1751, yearTo: 1776 });
    expect(one('in of voor 1779')).toEqual({ yearFrom: 1754, yearTo: 1779 });
    expect(one('na 1677 - voor 1683')).toEqual({ yearFrom: 1677, yearTo: 1683 });
    expect(one('voor 1744 - na 1760')).toEqual({ yearFrom: 1719, yearTo: 1785 });
    expect(one('1850 - na 1860')).toEqual({ yearFrom: 1850, yearTo: 1885 });
  });

  it('combines a qualifier with "ca."', () => {
    expect(one('na ca. 1659')).toEqual({ yearFrom: 1654, yearTo: 1689 });
    expect(one('voor ca. 1700')).toEqual({ yearFrom: 1670, yearTo: 1705 });
    expect(one('in of na ca. 1643 - 1648')).toEqual({ yearFrom: 1638, yearTo: 1648 });
    expect(one('ca. 1888 - in of voor 1893-06')).toEqual({ yearFrom: 1883, yearTo: 1893 });
  });

  it('reads the English forms the same way', () => {
    expect(one('c. 1825')).toEqual({ yearFrom: 1820, yearTo: 1830 });
    expect(one('after 1675')).toEqual({ yearFrom: 1675, yearTo: 1700 });
    expect(one('before 1611')).toEqual({ yearFrom: 1586, yearTo: 1611 });
    expect(one('in or after 1837 - in or before 1850')).toEqual({ yearFrom: 1837, yearTo: 1850 });
    expect(one('in or after c. 1643 - 1648')).toEqual({ yearFrom: 1638, yearTo: 1648 });
    expect(one('after c. 1659')).toEqual({ yearFrom: 1654, yearTo: 1689 });
    expect(one('C. 1825')).toEqual({ yearFrom: 1820, yearTo: 1830 });
    expect(one('circa 1825')).toEqual({ yearFrom: 1820, yearTo: 1830 });
    expect(one('ca.1825')).toEqual({ yearFrom: 1820, yearTo: 1830 });
  });

  it('gives the same range for the Dutch and the English string of one record', () => {
    expect(yearsFromRijksDate(['c. 1971', 'ca. 1971'])).toEqual({ yearFrom: 1966, yearTo: 1976 });
  });

  it('takes the overall earliest and latest of several strings', () => {
    expect(yearsFromRijksDate(['1694 - 1706', '1657'])).toEqual({ yearFrom: 1657, yearTo: 1706 });
    expect(yearsFromRijksDate(['ca. 1700', '1650', 'na 1720'])).toEqual({ yearFrom: 1650, yearTo: 1745 });
  });

  it('is undated for nothing, for text without a date and for an impossible range', () => {
    expect(yearsFromRijksDate([])).toEqual({});
    expect(one('')).toEqual({});
    expect(one('zonder datum')).toEqual({});
    expect(one('1900 - 1850')).toEqual({});
    expect(one('ca. 1850 - 18')).toEqual({});
    expect(one('1850 - 1860 - 1870')).toEqual({});
    expect(one('1850-1860')).toEqual({});
    expect(one('1850 of 1851')).toEqual({});
  });

  it('skips a string it cannot read and keeps the others', () => {
    expect(yearsFromRijksDate(['onbekend', '1816'])).toEqual({ yearFrom: 1816, yearTo: 1816 });
    expect(yearsFromRijksDate(['1900 - 1850', '1816'])).toEqual({ yearFrom: 1816, yearTo: 1816 });
  });

  it('never returns a year after the latest possible year or a placeholder year', () => {
    expect(one('9999')).toEqual({});
    expect(one('4712')).toEqual({});
    expect(one('1900 - 9999')).toEqual({});
    expect(one(`na ${LATEST_YEAR - 10}`)).toEqual({ yearFrom: LATEST_YEAR - 10, yearTo: LATEST_YEAR });
    expect(one(`ca. ${LATEST_YEAR - 2}`)).toEqual({ yearFrom: LATEST_YEAR - 7, yearTo: LATEST_YEAR });
  });

  it('reads early years and years before the common era as numbers, not as later years', () => {
    expect(one('800 - 950')).toEqual({ yearFrom: 800, yearTo: 950 });
    expect(one('ca. 150')).toEqual({ yearFrom: 145, yearTo: 155 });
    expect(one('-0500 - -0400')).toEqual({ yearFrom: -500, yearTo: -400 });
    expect(one('0')).toEqual({});
  });
});

describe('yearsFromFreeText', () => {
  it('reads the values of the plan', () => {
    expect(yearsFromFreeText('<span>circa 1900</span>')).toEqual({ yearFrom: 1895, yearTo: 1905 });
    expect(yearsFromFreeText('1965-03-04')).toEqual({ yearFrom: 1965, yearTo: 1965 });
    expect(yearsFromFreeText('unknown date')).toEqual({});
  });

  it('reads the common shapes of a date field', () => {
    expect(yearsFromFreeText('1893')).toEqual({ yearFrom: 1893, yearTo: 1893 });
    expect(yearsFromFreeText('1937-09')).toEqual({ yearFrom: 1937, yearTo: 1937 });
    expect(yearsFromFreeText('20 maart 1897')).toEqual({ yearFrom: 1897, yearTo: 1897 });
    expect(yearsFromFreeText('januari 1891')).toEqual({ yearFrom: 1891, yearTo: 1891 });
    expect(yearsFromFreeText('02-06-1768')).toEqual({ yearFrom: 1768, yearTo: 1768 });
    expect(yearsFromFreeText('tussen 1862 en 1874')).toEqual({ yearFrom: 1862, yearTo: 1874 });
    expect(yearsFromFreeText('1862 t/m 1864')).toEqual({ yearFrom: 1862, yearTo: 1864 });
    expect(yearsFromFreeText('1900-1910')).toEqual({ yearFrom: 1900, yearTo: 1910 });
    expect(yearsFromFreeText('voorstelling: 1567')).toEqual({ yearFrom: 1567, yearTo: 1567 });
    expect(yearsFromFreeText('1951-06-20 12:30:05')).toEqual({ yearFrom: 1951, yearTo: 1951 });
  });

  it('takes the earliest and the latest year', () => {
    expect(yearsFromFreeText('februari 1909 t/m april 1911')).toEqual({ yearFrom: 1909, yearTo: 1911 });
    expect(yearsFromFreeText('1874, 1862 en 1870')).toEqual({ yearFrom: 1862, yearTo: 1874 });
  });

  it('widens by five years for circa, ca. and c.', () => {
    expect(yearsFromFreeText('ca. 1860')).toEqual({ yearFrom: 1855, yearTo: 1865 });
    expect(yearsFromFreeText('ca 1860')).toEqual({ yearFrom: 1855, yearTo: 1865 });
    expect(yearsFromFreeText('Circa 1860')).toEqual({ yearFrom: 1855, yearTo: 1865 });
    expect(yearsFromFreeText('c. 1900')).toEqual({ yearFrom: 1895, yearTo: 1905 });
    expect(yearsFromFreeText('c.1900')).toEqual({ yearFrom: 1895, yearTo: 1905 });
    expect(yearsFromFreeText('ca. 1861 - ca. 1874')).toEqual({ yearFrom: 1856, yearTo: 1879 });
    expect(yearsFromFreeText('31 december 1729 ca.')).toEqual({ yearFrom: 1724, yearTo: 1734 });
  });

  it('reads "na" as 25 years on and "voor" as 25 years back', () => {
    expect(yearsFromFreeText('na 1885')).toEqual({ yearFrom: 1885, yearTo: 1910 });
    expect(yearsFromFreeText('voor 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('Voor 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('vóór 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('in of na 1885')).toEqual({ yearFrom: 1885, yearTo: 1910 });
    expect(yearsFromFreeText('in of voor 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('<span>voor  1905</span>')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('na 1885-03-01')).toEqual({ yearFrom: 1885, yearTo: 1910 });
  });

  it('reads the English words the same way', () => {
    expect(yearsFromFreeText('after 1885')).toEqual({ yearFrom: 1885, yearTo: 1910 });
    expect(yearsFromFreeText('before 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('in or after 1885')).toEqual({ yearFrom: 1885, yearTo: 1910 });
    expect(yearsFromFreeText('in or before 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('Before 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
  });

  it('gives the years the Rijksmuseum reading gives for the same words', () => {
    const texts = [
      'na 1885', 'voor 1905', 'in of na 1751', 'in of voor 1779', 'after 1675', 'before 1611', 'in or after 1837',
      'in or before 1850', 'na ca. 1659', 'voor ca. 1700', 'after c. 1659',
      'na 1677 - voor 1683', 'voor 1744 - na 1760', '1850 - na 1860', 'in of na 1837 - in of voor 1850',
    ];
    for (const text of texts) expect(yearsFromFreeText(text), text).toEqual(yearsFromRijksDate([text]));
  });

  it('uses "na" and "voor" only for an end that no other year gives', () => {
    // The first year starts the range and the last year ends it; the word reaches on only past those.
    expect(yearsFromFreeText('na 1677 - voor 1683')).toEqual({ yearFrom: 1677, yearTo: 1683 });
    expect(yearsFromFreeText('na 1880 en voor 1900')).toEqual({ yearFrom: 1880, yearTo: 1900 });
    expect(yearsFromFreeText('voor 1744 - na 1760')).toEqual({ yearFrom: 1719, yearTo: 1785 });
    expect(yearsFromFreeText('1850 - na 1860')).toEqual({ yearFrom: 1850, yearTo: 1885 });
    expect(yearsFromFreeText('voor 1905 (1898?)')).toEqual({ yearFrom: 1898, yearTo: 1905 });
    expect(yearsFromFreeText('1870, na 1885')).toEqual({ yearFrom: 1870, yearTo: 1910 });
    // The order in the text does not matter: a later year named first still ends the range.
    expect(yearsFromFreeText('1900, na 1880')).toEqual({ yearFrom: 1880, yearTo: 1900 });
    expect(yearsFromFreeText('1880, voor 1900')).toEqual({ yearFrom: 1880, yearTo: 1900 });
    // The same year twice: the word still counts.
    expect(yearsFromFreeText('1885 of na 1885')).toEqual({ yearFrom: 1885, yearTo: 1910 });
    expect(yearsFromFreeText('na 1885, 1885')).toEqual({ yearFrom: 1885, yearTo: 1910 });
    expect(yearsFromFreeText('1905 of voor 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('voor 1905, 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
  });

  it('reads "vóór" also when the accents are written as separate marks', () => {
    expect(yearsFromFreeText('vo\u0301o\u0301r 1905')).toEqual({ yearFrom: 1880, yearTo: 1905 });
  });

  it('widens "na" and "voor" with circa as well', () => {
    expect(yearsFromFreeText('na ca. 1885')).toEqual({ yearFrom: 1880, yearTo: 1915 });
    expect(yearsFromFreeText('voor circa 1905')).toEqual({ yearFrom: 1875, yearTo: 1910 });
    expect(yearsFromFreeText('voor c. 1905')).toEqual({ yearFrom: 1875, yearTo: 1910 });
  });

  it('reads "voor" in front of the year when the hidden machine-readable date follows', () => {
    expect(
      yearsFromFreeText('voor 1905<div style="display: none;">date QS:P,+1905-00-00T00:00:00Z/7,P1326,+1905-00-00T00:00:00Z/9</div>'),
    ).toEqual({ yearFrom: 1880, yearTo: 1905 });
    expect(yearsFromFreeText('na 1885date QS:P,+1885-00-00T00:00:00Z/7,P1319,+1885-00-00T00:00:00Z/9')).toEqual({
      yearFrom: 1885,
      yearTo: 1910,
    });
  });

  it('does not take "na" or "voor" that is part of a word, or that does not stand directly before the year', () => {
    expect(yearsFromFreeText('voorjaar 1905')).toEqual({ yearFrom: 1905, yearTo: 1905 });
    expect(yearsFromFreeText('najaar 1905')).toEqual({ yearFrom: 1905, yearTo: 1905 });
    expect(yearsFromFreeText('voorstelling: 1567')).toEqual({ yearFrom: 1567, yearTo: 1567 });
    expect(yearsFromFreeText('Panorama 1905')).toEqual({ yearFrom: 1905, yearTo: 1905 });
    expect(yearsFromFreeText('hierna 1905')).toEqual({ yearFrom: 1905, yearTo: 1905 });
    expect(yearsFromFreeText('daarvoor 1905')).toEqual({ yearFrom: 1905, yearTo: 1905 });
    expect(yearsFromFreeText('opname voor de sloop, 1905')).toEqual({ yearFrom: 1905, yearTo: 1905 });
    expect(yearsFromFreeText('voor-1905')).toEqual({ yearFrom: 1905, yearTo: 1905 });
    expect(yearsFromFreeText('1885 na')).toEqual({ yearFrom: 1885, yearTo: 1885 });
  });

  it('keeps "na" and "voor" inside the years that can be real', () => {
    expect(yearsFromFreeText(`na ${LATEST_YEAR - 10}`)).toEqual({ yearFrom: LATEST_YEAR - 10, yearTo: LATEST_YEAR });
    expect(yearsFromFreeText(`na ca. ${LATEST_YEAR - 10}`)).toEqual({ yearFrom: LATEST_YEAR - 15, yearTo: LATEST_YEAR });
    // A number that is no year stays no year, with the word or without.
    expect(yearsFromFreeText('voor 1399')).toEqual({});
    expect(yearsFromFreeText('na 9999')).toEqual({});
    expect(yearsFromFreeText('voor 12345')).toEqual({});
  });

  it('is still undated for an upload date with such a word', () => {
    expect(yearsFromFreeText('voor 2005 (originele uploaddatum)')).toEqual({});
  });

  it('does not take part of a word or the initials of a name for "circa"', () => {
    expect(yearsFromFreeText('Toscane 1900')).toEqual({ yearFrom: 1900, yearTo: 1900 });
    expect(yearsFromFreeText('etc. 1900')).toEqual({ yearFrom: 1900, yearTo: 1900 });
    expect(yearsFromFreeText('foto J.C. 1900')).toEqual({ yearFrom: 1900, yearTo: 1900 });
    expect(yearsFromFreeText('circart 1900')).toEqual({ yearFrom: 1900, yearTo: 1900 });
  });

  it('ignores the hidden machine-readable date behind the text', () => {
    expect(
      yearsFromFreeText('1893<div style="display: none;">date QS:P571,+1893-00-00T00:00:00Z/9</div>'),
    ).toEqual({ yearFrom: 1893, yearTo: 1893 });
    // P1480 is a property number, not the year 1480.
    expect(
      yearsFromFreeText('ca. 1860<div style="display: none;">date QS:P,+1860-00-00T00:00:00Z/9,P1480,Q5727902</div>'),
    ).toEqual({ yearFrom: 1855, yearTo: 1865 });
    // The first hidden value of a range is the century (1850), not a year of the range.
    expect(
      yearsFromFreeText(
        'tussen 1862 en 1874<div style="display: none;">date QS:P,+1850-00-00T00:00:00Z/7,P1319,+1862-00-00T00:00:00Z/9,P1326,+1874-00-00T00:00:00Z/9</div>',
      ),
    ).toEqual({ yearFrom: 1862, yearTo: 1874 });
    expect(yearsFromFreeText('<span style="display:none">1480</span>1893')).toEqual({ yearFrom: 1893, yearTo: 1893 });
  });

  it('ignores the machine-readable date when the tags were stripped before', () => {
    expect(yearsFromFreeText('ca. 1860date QS:P,+1860-00-00T00:00:00Z/9,P1480,Q5727902')).toEqual({
      yearFrom: 1855,
      yearTo: 1865,
    });
    expect(
      yearsFromFreeText('tussen 1862 en 1874 date QS:P,+1850-00-00T00:00:00Z/7,P1319,+1862-00-00T00:00:00Z/9,P1326,+1874-00-00T00:00:00Z/9'),
    ).toEqual({ yearFrom: 1862, yearTo: 1874 });
  });

  it('does not read a number glued to a letter or to more digits as a year', () => {
    expect(yearsFromFreeText('P1480')).toEqual({});
    expect(yearsFromFreeText('Q19652')).toEqual({});
    expect(yearsFromFreeText('foto 12345 uit 1920')).toEqual({ yearFrom: 1920, yearTo: 1920 });
    expect(yearsFromFreeText('20011913')).toEqual({});
    expect(yearsFromFreeText('nr. 010005000406')).toEqual({});
    expect(yearsFromFreeText('scan 1600x1200')).toEqual({});
    expect(yearsFromFreeText('1893a')).toEqual({});
  });

  it('reads the year of a decade written with an s', () => {
    expect(yearsFromFreeText('1940s')).toEqual({ yearFrom: 1940, yearTo: 1940 });
    expect(yearsFromFreeText('jaren 1940')).toEqual({ yearFrom: 1940, yearTo: 1940 });
  });

  it('takes only years from 1400 to the latest possible year', () => {
    expect(yearsFromFreeText('1399')).toEqual({});
    expect(yearsFromFreeText('1400')).toEqual({ yearFrom: 1400, yearTo: 1400 });
    expect(yearsFromFreeText(String(LATEST_YEAR))).toEqual({ yearFrom: LATEST_YEAR, yearTo: LATEST_YEAR });
    expect(yearsFromFreeText(String(LATEST_YEAR + 1))).toEqual({});
    expect(yearsFromFreeText('opname 1200 of 2100')).toEqual({});
    expect(yearsFromFreeText('4712')).toEqual({});
    expect(yearsFromFreeText('9999')).toEqual({});
    expect(yearsFromFreeText(`ca. ${LATEST_YEAR - 1}`)).toEqual({ yearFrom: LATEST_YEAR - 6, yearTo: LATEST_YEAR });
  });

  it('is undated without a year', () => {
    expect(yearsFromFreeText('')).toEqual({});
    expect(yearsFromFreeText('Datum onbekend')).toEqual({});
    expect(yearsFromFreeText('~ving')).toEqual({});
    expect(yearsFromFreeText('<p></p>')).toEqual({});
  });

  it('is undated for the day a file was uploaded, which is not the date of the picture', () => {
    expect(yearsFromFreeText('25 juli 2005 (originele uploaddatum)')).toEqual({});
    expect(yearsFromFreeText('25 July 2005 (original upload date)')).toEqual({});
  });

  it('does not read a character code as a year', () => {
    expect(yearsFromFreeText('1893&#1502;')).toEqual({ yearFrom: 1893, yearTo: 1893 });
    expect(yearsFromFreeText('1862&nbsp;&ndash;&nbsp;1874')).toEqual({ yearFrom: 1862, yearTo: 1874 });
    expect(yearsFromFreeText('1862&#8211;1874')).toEqual({ yearFrom: 1862, yearTo: 1874 });
  });

  it('strips tags without gluing the text around them together', () => {
    expect(yearsFromFreeText('<b>18</b><i>93</i>')).toEqual({});
    expect(yearsFromFreeText('<time datetime="1893-05-01">mei 1893</time>')).toEqual({ yearFrom: 1893, yearTo: 1893 });
  });
});

describe('yearsWithoutTypingError', () => {
  it('drops a year before 1400 on a photo or postcard: nobody dated a photo that way on purpose', () => {
    // The three archive records that carry such a year: 1069, 1085 and 1190 on a photo.
    expect(yearsWithoutTypingError('photo', { yearFrom: 1069, yearTo: 1069 })).toEqual({});
    expect(yearsWithoutTypingError('photo', { yearFrom: 1085, yearTo: 1085 })).toEqual({});
    expect(yearsWithoutTypingError('photo', { yearFrom: 1190, yearTo: 1190 })).toEqual({});
    expect(yearsWithoutTypingError('postcard', { yearFrom: 1190, yearTo: 1190 })).toEqual({});
    expect(yearsWithoutTypingError('photo', { yearFrom: FIRST_YEAR_ON_A_PHOTO - 1, yearTo: FIRST_YEAR_ON_A_PHOTO - 1 })).toEqual({});
    expect(yearsWithoutTypingError('photo', { yearFrom: 18, yearTo: 18 })).toEqual({});
    expect(yearsWithoutTypingError('photo', { yearFrom: -500, yearTo: -400 })).toEqual({});
  });

  it('drops the whole range when one end is such a year', () => {
    expect(yearsWithoutTypingError('photo', { yearFrom: 1085, yearTo: 1985 })).toEqual({});
    expect(yearsWithoutTypingError('photo', { yearFrom: 1190 })).toEqual({});
    expect(yearsWithoutTypingError('postcard', { yearTo: 1190 })).toEqual({});
  });

  it('uses 1400 as the first year that is kept', () => {
    expect(FIRST_YEAR_ON_A_PHOTO).toBe(1400);
    expect(yearsWithoutTypingError('photo', { yearFrom: 1400, yearTo: 1400 })).toEqual({ yearFrom: 1400, yearTo: 1400 });
  });

  it('keeps a photo dated from 1400 on, also when that is before photography', () => {
    // A photo of a painting is often dated by the painting.
    expect(yearsWithoutTypingError('photo', { yearFrom: 1650, yearTo: 1660 })).toEqual({ yearFrom: 1650, yearTo: 1660 });
    expect(yearsWithoutTypingError('photo', { yearFrom: 1894, yearTo: 1894 })).toEqual({ yearFrom: 1894, yearTo: 1894 });
    expect(yearsWithoutTypingError('postcard', { yearFrom: 1905, yearTo: 1910 })).toEqual({ yearFrom: 1905, yearTo: 1910 });
  });

  it('keeps an early year on every other kind', () => {
    const others: Kind[] = ['print', 'map', 'poster', 'drawing', 'building-drawing', 'painting', 'other'];
    for (const kind of others) {
      expect(yearsWithoutTypingError(kind, { yearFrom: 1069, yearTo: 1069 }), kind).toEqual({ yearFrom: 1069, yearTo: 1069 });
    }
  });

  it('leaves an undated record undated', () => {
    expect(yearsWithoutTypingError('photo', {})).toEqual({});
    expect(yearsWithoutTypingError('print', {})).toEqual({});
  });

  it('takes a whole record and gives back only the years', () => {
    const record = { kind: 'photo' as Kind, title: 'Entrepotdok', yearFrom: 1190, yearTo: 1190, dateText: '1190-01-01/1190-12-31' };
    expect(yearsWithoutTypingError(record.kind, record)).toEqual({});
    // The source's own wording is not touched.
    expect(record.dateText).toBe('1190-01-01/1190-12-31');
    expect(record.yearFrom).toBe(1190);
    const fine = { kind: 'photo' as Kind, title: 'Dam', yearFrom: 1894, yearTo: 1895, dateText: '1894/1895' };
    expect(yearsWithoutTypingError(fine.kind, fine)).toEqual({ yearFrom: 1894, yearTo: 1895 });
  });
});
