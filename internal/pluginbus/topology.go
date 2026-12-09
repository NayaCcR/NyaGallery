package pluginbus

import (
	"fmt"
	"regexp"
	"sort"
)

type LoadedPlugin struct {
	Manifest    Manifest
	Dir         string
	Bundled     bool
	Enabled     bool
	LastStatus  string
	LastError   string
	Config      map[string]any
	URLMatchers []*regexp.Regexp
}

type Topology struct {
	plugins map[string]*LoadedPlugin
}

func NewTopology(plugins map[string]*LoadedPlugin) *Topology {
	return &Topology{plugins: plugins}
}

// ResolveProvider returns the enabled plugin ID providing the requested capability.
func (t *Topology) ResolveProvider(capability string) (*LoadedPlugin, bool) {
	ids := make([]string, 0, len(t.plugins))
	for id := range t.plugins {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		p := t.plugins[id]
		if !p.Enabled {
			continue
		}
		for _, capName := range p.Manifest.Provides {
			if capName == capability {
				return p, true
			}
		}
	}
	return nil, false
}

// ValidateEnable checks that all hard `requires` capabilities are satisfied by currently enabled plugins.
func (t *Topology) ValidateEnable(pluginID string) ([]string, error) {
	p, ok := t.plugins[pluginID]
	if !ok {
		return nil, fmt.Errorf("plugin %q not found", pluginID)
	}
	missing := []string{}
	for _, req := range p.Manifest.Requires {
		if _, found := t.ResolveProvider(req); !found {
			missing = append(missing, req)
		}
	}
	if len(missing) > 0 {
		return missing, fmt.Errorf("plugin %q requires missing enabled capabilities: %v", pluginID, missing)
	}
	return nil, nil
}

// DependentsOf returns all enabled plugin IDs that have a hard `requires` on any capability exclusively provided by pluginID.
func (t *Topology) DependentsOf(pluginID string) []string {
	target, ok := t.plugins[pluginID]
	if !ok || !target.Enabled || len(target.Manifest.Provides) == 0 {
		return nil
	}
	exclusiveCaps := make(map[string]bool)
	for _, capName := range target.Manifest.Provides {
		otherProvides := false
		for id, other := range t.plugins {
			if id == pluginID || !other.Enabled {
				continue
			}
			for _, oc := range other.Manifest.Provides {
				if oc == capName {
					otherProvides = true
					break
				}
			}
			if otherProvides {
				break
			}
		}
		if !otherProvides {
			exclusiveCaps[capName] = true
		}
	}
	if len(exclusiveCaps) == 0 {
		return nil
	}
	dependents := []string{}
	for id, other := range t.plugins {
		if id == pluginID || !other.Enabled {
			continue
		}
		for _, req := range other.Manifest.Requires {
			if exclusiveCaps[req] {
				dependents = append(dependents, id)
				break
			}
		}
	}
	sort.Strings(dependents)
	return dependents
}

// MatchURL returns the first enabled plugin whose url_patterns matches rawURL.
func (t *Topology) MatchURL(rawURL string) (*LoadedPlugin, []string, bool) {
	ids := make([]string, 0, len(t.plugins))
	for id := range t.plugins {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		p := t.plugins[id]
		if !p.Enabled {
			continue
		}
		for _, re := range p.URLMatchers {
			if groups := re.FindStringSubmatch(rawURL); groups != nil {
				return p, groups, true
			}
		}
	}
	return nil, nil, false
}
