class CmuxVscodeViewer < Formula
  desc "VS Code style editor for files opened in cmux"
  homepage "https://github.com/jairoperezaquino/cmux-vscode-viewer"
  url "https://github.com/jairoperezaquino/cmux-vscode-viewer/archive/refs/tags/v1.0.0.tar.gz"
  sha256 "369067d449b41ebadb4c53cbd29842a41f802c0d07b2260efa8f6b12162bec13"
  license all_of: ["MIT", "BSD-3-Clause", "CC-BY-4.0"]

  bottle do
    root_url "https://github.com/jairoperezaquino/cmux-vscode-viewer/releases/download/v1.0.0"
    sha256 cellar: :any_skip_relocation, all: "e9424035960fbc14e932c8bfce59c80b7c1d64819dd310929a3734e8ef33b7bd"
  end

  depends_on "go" => :build
  depends_on "node" => :build
  depends_on macos: :sonoma

  def install
    system "npm", "ci", "--omit=dev", *std_npm_args(prefix: false)
    system "node", "tools/build.mjs"
    # One program for both kinds of Mac, so that one bottle does for all of them.
    ENV["CGO_ENABLED"] = "0"
    ENV["GOOS"] = "darwin"
    %w[arm64 amd64].each do |arch|
      with_env(GOARCH: arch) do
        system "go", "build", *std_go_args(ldflags: "-s -w -X main.version=#{version}", output: buildpath/arch)
      end
    end
    system "/usr/bin/lipo", "-create", "-output", "cmux-code", "arm64", "amd64"
    system "/usr/bin/codesign", "--force", "--sign", "-", "cmux-code"
    bin.install "cmux-code"
    prefix.install "THIRD_PARTY_NOTICES.md", "third_party/licenses"
    (prefix/"third_party").install "third_party/NOTICES-grammars.md"
  end

  def caveats
    <<~EOS
      To make cmux open files with it:
        cmux-code setup
      To go back, before uninstalling:
        cmux-code undo
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/cmux-code version")
    archs = shell_output("/usr/bin/lipo -archs #{bin}/cmux-code")
    assert_match "arm64", archs
    assert_match "x86_64", archs
    port = free_port
    ENV["CMUX_CODE_PORT"] = port.to_s
    ENV["CMUX_CODE_STATE"] = testpath/"state"
    (testpath/"hello.py").write "print('hello')\n"
    pid = spawn bin/"cmux-code", "serve"
    sleep 2
    begin
      token = (testpath/"state/token").read.strip
      page = shell_output("curl -sL -c jar -b jar 'http://127.0.0.1:#{port}/open?t=#{token}&path=#{testpath}/hello.py'")
      assert_match "print('hello')", page
      assert_match " 403 ", shell_output("curl -si http://127.0.0.1:#{port}/api/file")
    ensure
      Process.kill "TERM", pid
    end
  end
end
