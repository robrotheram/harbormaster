package shared

import "time"

type ConnectionProfile struct {
	ID          string           `json:"id"`
	Name        string           `json:"name"`
	Description string           `json:"description"`
	Policy      ConnectionPolicy `json:"policy"`
	Revision    int              `json:"revision"`
	UpdatedAt   time.Time        `json:"updated_at"`
}

// Single-profile workers retain the original metadata shape.
func (w Workspace) SelectedConnectionProfileIDs() []string {
	if w.ConnectionProfileID != "" {
		return []string{w.ConnectionProfileID}
	}
	return w.ConnectionProfileIDs
}

func DefaultConnectionProfiles() []ConnectionProfile {
	return []ConnectionProfile{
		{ID: "blocked", Name: "Blocked", Description: "Platform integrations only.", Policy: ConnectionPolicy{Mode: "blocked", Destinations: []string{}}, Revision: 1},
		{ID: "github", Name: "GitHub only", Description: "GitHub HTTPS Git through the proxy.", Policy: ConnectionPolicy{Mode: "allowlist", Destinations: []string{"github.com:443"}}, Revision: 1},
		DevelopmentConnectionProfile(),
		{ID: "open", Name: "Fully open", Description: "Unrestricted direct networking and DNS.", Policy: ConnectionPolicy{Mode: "open", Destinations: []string{}}, Revision: 1},
	}
}

// DevelopmentConnectionProfile is opt-in. Return a fresh slice so an edit to
// one profile cannot change the destinations of another workspace.
func DevelopmentConnectionProfile() ConnectionProfile {
	return ConnectionProfile{
		ID: "custom", Name: "Development allowlist", Revision: 1,
		Description: "GitHub and public language package registries over HTTPS. Includes package indexes and download hosts.",
		Policy: ConnectionPolicy{Mode: "allowlist", Destinations: []string{
			// Source archives and JavaScript / TypeScript (npm, Yarn, Deno, JSR)
			"github.com:443",
			"registry.npmjs.org:443",
			"registry.yarnpkg.com:443",
			"jsr.io:443",
			"npm.jsr.io:443",
			"deno.land:443",
			"codeload.github.com:443",
			// Python and Conda
			"pypi.org:443",
			"files.pythonhosted.org:443",
			"repo.anaconda.com:443",
			"conda.anaconda.org:443",
			// Rust and Go
			"crates.io:443",
			"index.crates.io:443",
			"static.crates.io:443",
			"proxy.golang.org:443",
			"sum.golang.org:443",
			// JVM, Android, Scala and Clojure
			"repo.maven.apache.org:443",
			"repo1.maven.org:443",
			"plugins.gradle.org:443",
			"plugins-artifacts.gradle.org:443",
			"repo.gradle.org:443",
			"maven.google.com:443",
			"dl.google.com:443",
			"repo.scala-sbt.org:443",
			"repo.clojars.org:443",
			// .NET and PowerShell
			"api.nuget.org:443",
			"www.nuget.org:443",
			"globalcdn.nuget.org:443",
			"www.powershellgallery.com:443",
			"cdn.powershellgallery.com:443",
			// Ruby and PHP
			"rubygems.org:443",
			"index.rubygems.org:443",
			"packagist.org:443",
			"repo.packagist.org:443",
			// Erlang, Elixir, Gleam, Dart and CocoaPods
			"hex.pm:443",
			"repo.hex.pm:443",
			"builds.hex.pm:443",
			"pub.dev:443",
			"cdn.cocoapods.org:443",
			"cdn.jsdelivr.net:443",
			// C/C++, embedded development and D
			"center2.conan.io:443",
			"api.registry.platformio.org:443",
			"dl.registry.platformio.org:443",
			"code.dlang.org:443",
			// R and Julia
			"cran.r-project.org:443",
			"cloud.r-project.org:443",
			"bioconductor.org:443",
			"pkg.julialang.org:443",
			"eu-central.pkg.julialang.org:443",
			"us-east.pkg.julialang.org:443",
			"us-west.pkg.julialang.org:443",
			"kr.pkg.julialang.org:443",
			"storage.julialang.net:443",
			// Haskell, OCaml, Elm and Racket
			"hackage.haskell.org:443",
			"hackage-content.haskell.org:443",
			"opam.ocaml.org:443",
			"package.elm-lang.org:443",
			"pkgs.racket-lang.org:443",
			// Perl, Lua, Haxe and Emacs Lisp
			"cpan.metacpan.org:443",
			"www.cpan.org:443",
			"luarocks.org:443",
			"lib.haxe.org:443",
			"elpa.gnu.org:443",
			"melpa.org:443",
		}},
	}
}
