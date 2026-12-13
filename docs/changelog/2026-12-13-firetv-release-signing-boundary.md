# Fire TV release signing boundary

The native builder previously generated a disposable signing key by default
while writing the public download. Rebuilding could silently rotate identity
and make an in-place update impossible for paired installed TVs.

Release builds now require explicit configured signing inputs before Android
compilation. A verified candidate must match the existing public APK signer
before same-directory atomic replacement. Disposable signing requires an
explicit developer mode and an output outside public, including symlink paths.
Executable shell regressions protect missing/partial configuration, developer
output and matching/mismatched signer boundaries. No APK or installed TV was
changed to qualify this guard. Production signing-key availability and repair
of already divergent installed cohorts remain separate work.
