/** Every feature module, installed in this order. Each lives in its own folder and only touches its own files. */
import type { Feature } from '../core/registry';
import markup from './markup';
import comments from './comments';
import draw from './draw';
import fillsign from './fillsign';
import forms from './forms';
import edit from './edit';
import organize from './organize';
import navigate from './navigate';
import protect from './protect';
import ocr from './ocr';
import pagetools from './pagetools';
import convert from './convert';
import compare from './compare';
import certsign from './certsign';
import home from './home';

export const features: Feature[] = [markup, comments, draw, fillsign, forms, edit, organize, navigate, protect, ocr, pagetools, convert, compare, certsign, home];
