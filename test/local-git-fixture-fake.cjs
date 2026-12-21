'use strict';
// The same fixture as test/local-git-fixture.cjs, run against the in-memory git of test/fake-git.cjs so that unit tests start no
// process and read no real repository. The real-git behavior these cases stand for is checked by the integration specs.
const {withFakeGit} = require('./fake-git.cjs');
const {repository: real} = require('./local-git-fixture.cjs');

const repository = (run, setup) => withFakeGit(() => real(run, setup));
module.exports = {repository};
