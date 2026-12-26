import { useEffect, useRef, useState } from 'react';
import { useDocument } from './api.js';
import CatalogMap from './CatalogMap.jsx';
import PermissionEditor from './PermissionEditor.jsx';
import ResourceEditor from './ResourceEditor.jsx';
import ResourceList from './ResourceList.jsx';
import ResourceView from './ResourceView.jsx';
import { NAVIGATION, RESOURCES } from './resources.js';
import { paths, useRoute } from './router.js';
import { Dialog, Empty } from './ui.jsx';

export default function App() {
  const { route, blocked, stay, leave } = useRoute();
  const [notice, setNotice] = useState(null);
  const config = useDocument('config.json');
  const main = useRef(null);
  const place = `${route.type}/${route.page}/${route.id}`;

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Tell screen readers and the tab strip that the page changed.
  const firstPage = useRef(true);
  useEffect(() => {
    const heading = main.current?.querySelector('h1');
    document.title = `${heading?.textContent || 'Service catalog'} | Service catalog`;
    if (!firstPage.current) heading?.focus({ preventScroll: true });
    firstPage.current = false;
  }, [place]);

  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); main.current.focus(); }}>Skip to content</a>
      <nav className="side" aria-label="Resources">
        <div className="brand">
          <strong>Service catalog</strong>
          {config.data && <span title="The component this interface works with">{config.data.component}</span>}
        </div>
        <a className="nav-map" href={paths.map} aria-current={route.page === 'map' ? 'page' : undefined}>Catalog map</a>
        {NAVIGATION.map((group) => (
          <section key={group.title}>
            <h2>{group.title}</h2>
            <ul>
              {group.types.map((type) => (
                <li key={type}>
                  <a href={paths.list(type)} aria-current={route.type === type ? 'page' : undefined}>
                    <i className="port" data-type={type} />{RESOURCES[type].many}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <main id="main" ref={main} tabIndex={-1} key={place}>
        <Page route={route} onDone={setNotice} />
      </main>
      <div className="notice" role="status">{notice && <p>{notice}</p>}</div>
      {blocked && (
        <Dialog title="Leave without saving?" onClose={stay}>
          <p>The changes in this form have not been saved.</p>
          <div className="actions">
            <button type="button" className="danger" onClick={leave}>Leave without saving</button>
            <button type="button" onClick={stay}>Keep editing</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Page({ route, onDone }) {
  const { type, page, id } = route;
  if (page === 'map') return <CatalogMap />;
  if (!Object.hasOwn(RESOURCES, type)) {
    return <Empty title="Page not found"><p>Choose a resource from the menu.</p></Empty>;
  }
  if (page === 'list') return <ResourceList type={type} />;
  if (page === 'item') return <ResourceView type={type} id={id} onDone={onDone} />;
  const Editor = type === 'permissionSpecificationSet' ? PermissionEditor : ResourceEditor;
  return <Editor type={type} id={page === 'edit' ? id : undefined} onDone={onDone} />;
}
