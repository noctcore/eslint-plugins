import architecture from '../../eslint-plugin-architecture/src/index';
import asyncSafety from '../../eslint-plugin-async-safety/src/index';
import codeQuality from '../../eslint-plugin-code-quality/src/index';
import contracts from '../../eslint-plugin-contracts/src/index';
import dates from '../../eslint-plugin-dates/src/index';
import electron from '../../eslint-plugin-electron/src/index';
import llm from '../../eslint-plugin-llm/src/index';
import nestjs from '../../eslint-plugin-nestjs/src/index';
import monorepo from '../../eslint-plugin-monorepo/src/index';
import observability from '../../eslint-plugin-observability/src/index';
import prisma from '../../eslint-plugin-prisma/src/index';
import query from '../../eslint-plugin-query/src/index';
import react from '../../eslint-plugin-react/src/index';
import rsc from '../../eslint-plugin-rsc/src/index';
import security from '../../eslint-plugin-security/src/index';
import three from '../../eslint-plugin-three/src/index';

/** Every plugin of the repo, by package name without `eslint-plugin-`. */
export const PLUGINS = {
  architecture,
  'async-safety': asyncSafety,
  'code-quality': codeQuality,
  contracts,
  dates,
  electron,
  llm,
  monorepo,
  nestjs,
  observability,
  prisma,
  query,
  react,
  rsc,
  security,
  three,
};
