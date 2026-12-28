# Contributing

Bug reports and ideas are welcome as [issues](https://github.com/RikoAppDev/carvesim/issues). For a bug, say which resort and browser it was and what you did just before.

## Changes to the code

1. Open an issue first and wait for an answer, so that no work is wasted.
2. Keep to one topic per pull request.
3. Run `pnpm test` and `pnpm build`; both have to pass. For changes to pistes, lifts or movement also run `pnpm check:spawns` and `pnpm check:walk`.
4. Give the pull request a title in the form `fix(lifts): keep the queue in order`. It becomes the message of the commit.

Every pull request is reviewed before it is merged.

## Please leave out

- passwords, keys, e-mail addresses and paths from your computer: GitHub keeps the content of a pull request even after it is closed;
- pictures, models, sounds and data without a licence that allows sharing them. Name the source and add it to `public/CREDITS.md`;
- logos and names of brands.

## Licence

Your contribution is published under the licence of the project, the [GNU Affero General Public License, version 3](LICENSE).
