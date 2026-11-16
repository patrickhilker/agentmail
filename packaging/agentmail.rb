# Template for Formula/agentmail.rb in patrickhilker/homebrew-tap.
# The release workflow fills in @VERSION@ and @SHA256@ and pushes it to the tap.
class Agentmail < Formula
  desc "Email for AI agents on a catch-all IMAP/SMTP mailbox"
  homepage "https://github.com/patrickhilker/agentmail"
  url "https://github.com/patrickhilker/agentmail/releases/download/v@VERSION@/agentmail.mjs"
  version "@VERSION@"
  sha256 "@SHA256@"
  license "MIT"

  depends_on "node"

  def install
    libexec.install "agentmail.mjs"
    (bin/"agentmail").write <<~SH
      #!/bin/sh
      exec "#{Formula["node"].opt_bin}/node" "#{libexec}/agentmail.mjs" "$@"
    SH
  end

  def caveats
    <<~EOS
      Set up the mailbox and the Claude Code skill:
        agentmail config init
    EOS
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/agentmail --version").strip
  end
end
