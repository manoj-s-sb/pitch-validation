import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import axios from 'axios';
import { AlertTriangle, Music, Download as DownloadIcon } from 'lucide-react';
import Header from './components/Header';
import Toolbar from './components/Toolbar';
import FileList from './components/FileList';
import Modal from './components/Modal';
import CSVTable from './components/CSVTable';
import PitchMapping from './components/PitchMapping';
import BulkUpload from './components/BulkUpload';
import SessionReport from './components/SessionReport';
import { SERVER, LAST_PLAYED_API, getExt, getFileType, parseDirectoryListing, sortByLastPlayed } from './utils/files';
import { parseScoringStats, parsePitchBalls } from './utils/pitch';
import { generateSessionReportCSV, generateBulkReportCSV, downloadCSV } from './utils/reports';

const BASE_PATH = '/';

export default function App() {
  const [currentPath, setCurrentPath] = useState(BASE_PATH);
  const [allItems, setAllItems] = useState([]);
  const [lastPlayed, setLastPlayed] = useState({}); // folder path -> time of its last ball
  const [viewMode, setViewMode] = useState('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTitle, setModalTitle] = useState('');
  const [currentFileUrl, setCurrentFileUrl] = useState('');
  const [currentCsvData, setCurrentCsvData] = useState(null);
  const [scoringCsvData, setScoringCsvData] = useState(null);

  // Per-session scoring summary (keyed by folder href) for the session list tiles
  const [sessionStats, setSessionStats] = useState({});
  const [modalView, setModalView] = useState(null); // 'image' | 'video' | 'audio' | 'csv-table' | 'csv-pitchmap' | 'text' | 'pdf' | 'no-preview' | 'bulk-upload' | 'bulk-view'
  const [modalContent, setModalContent] = useState(null); // for text/other content

  // Bulk state
  const [bulkCsvFiles, setBulkCsvFiles] = useState([]);
  const [bulkMode, setBulkMode] = useState(false);
  const [activeBulkIndex, setActiveBulkIndex] = useState(0);

  // Session report (stays mounted while a ball is open, so closing the ball returns to the same place)
  const [reportOpen, setReportOpen] = useState(false);
  const [openedBall, setOpenedBall] = useState(null); // { row, targets } for the ball picked in the report
  const ballRequest = useRef(0);

  // Drag & drop
  const contentRef = useRef(null);

  // Fetch directory
  const navigate = useCallback(async (path) => {
    setReportOpen(false);
    setCurrentPath(path);
    setSearchQuery('');
    setLoading(true);
    setError(null);
    // Not awaited: without it the folders still show, in their old order.
    axios
      .get(LAST_PLAYED_API, { timeout: 10000 })
      .then((resp) => setLastPlayed(resp.data))
      .catch(() => {});
    try {
      const resp = await axios.get(SERVER + path);
      const items = parseDirectoryListing(resp.data);
      setAllItems(items);
      setLoading(false);
    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  }, []);

  const goBack = useCallback(() => {
    let path = currentPath.replace(/\/$/, '');
    const lastSlash = path.lastIndexOf('/');
    path = lastSlash > 0 ? path.substring(0, lastSlash + 1) : '/';
    navigate(path);
  }, [currentPath, navigate]);

  // CSV upload (single)
  const handleCsvFileUpload = useCallback((file) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const csvText = e.target.result;
      setCurrentCsvData(csvText);
      setCurrentFileUrl('');
      setModalTitle(file.name);
      setModalView('csv-pitchmap');
      setModalContent(csvText);
      setBulkMode(false);
      setModalOpen(true);
    };
    reader.readAsText(file);
  }, []);

  // Init
  useEffect(() => {
    navigate(BASE_PATH);
  }, [navigate]);

  // When a listing contains session folders, pull each session's scoring_stats.csv
  // so the tiles can show runs/wickets without opening the session.
  useEffect(() => {
    const sessionDirs = allItems.filter((i) => i.isDir && i.name.toLowerCase().startsWith('session'));
    setSessionStats({});
    if (sessionDirs.length === 0) return;

    let cancelled = false;
    (async () => {
      const results = await Promise.all(
        sessionDirs.map(async (dir) => {
          const base = SERVER + currentPath + dir.href;
          // Primary: scoring_stats.csv → full runs/wickets summary
          try {
            const resp = await axios.get(base + 'scoring_stats.csv', {
              responseType: 'text',
              transformResponse: [(d) => d],
            });
            if (typeof resp.data === 'string' && resp.data.includes('Ball Number')) {
              const summary = parseScoringStats(resp.data).summary;
              if (summary) return [dir.href, summary];
            }
          } catch {
            /* fall through to stats.csv */
          }
          // Fallback: no scoring_stats.csv → read scoring (or just ball count) from stats.csv
          try {
            const statsResp = await axios.get(base + 'stats.csv', {
              responseType: 'text',
              transformResponse: [(d) => d],
            });
            if (typeof statsResp.data === 'string' && statsResp.data.includes('Ball ID')) {
              // stats.csv may embed Runs/Wicket columns — use them for a full score.
              const embedded = parseScoringStats(statsResp.data).summary;
              if (embedded) return [dir.href, embedded];
              // Otherwise show just the number of balls bowled.
              const { balls } = parsePitchBalls(statsResp.data);
              if (balls.length > 0) return [dir.href, { balls: balls.length, fallback: true }];
            }
          } catch {
            /* no stats.csv either — tile shows no score */
          }
          return [dir.href, null];
        }),
      );
      if (cancelled) return;
      const map = {};
      results.forEach(([href, summary]) => {
        if (summary) map[href] = summary;
      });
      setSessionStats(map);
    })();

    return () => {
      cancelled = true;
    };
  }, [allItems, currentPath]);

  // Drag & drop on main content
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const prevent = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const dragOver = (e) => {
      prevent(e);
      content.classList.add('drag-over');
    };
    const dragLeave = (e) => {
      prevent(e);
      content.classList.remove('drag-over');
    };
    const drop = (e) => {
      prevent(e);
      content.classList.remove('drag-over');
      const file = e.dataTransfer.files[0];
      if (!file || !file.name.toLowerCase().endsWith('.csv')) return;
      handleCsvFileUpload(file);
    };
    content.addEventListener('dragenter', dragOver);
    content.addEventListener('dragover', dragOver);
    content.addEventListener('dragleave', dragLeave);
    content.addEventListener('drop', drop);
    return () => {
      content.removeEventListener('dragenter', dragOver);
      content.removeEventListener('dragover', dragOver);
      content.removeEventListener('dragleave', dragLeave);
      content.removeEventListener('drop', drop);
    };
  }, [handleCsvFileUpload]);

  // File items
  const sortedItems = useMemo(
    () => sortByLastPlayed(allItems, currentPath, lastPlayed),
    [allItems, currentPath, lastPlayed],
  );
  const filteredItems = searchQuery
    ? sortedItems.filter((item) => item.name.toLowerCase().includes(searchQuery.toLowerCase()))
    : sortedItems;

  const dirs = filteredItems.filter((i) => i.isDir).length;
  const files = filteredItems.length - dirs;

  // Open file
  const openFile = useCallback(async (name, path) => {
    const url = SERVER + path;
    setCurrentFileUrl(url);
    setModalTitle(name);
    setCurrentCsvData(null);
    setScoringCsvData(null);
    setBulkMode(false);

    const type = getFileType(name);
    const ext = getExt(name);

    if (type === 'image') {
      setModalView('image');
      setModalContent(url);
    } else if (type === 'video') {
      setModalView('video');
      setModalContent({ url, ext });
    } else if (type === 'audio') {
      setModalView('audio');
      setModalContent(url);
    } else if (ext === 'csv') {
      setModalView('csv-table');
      setModalContent('loading');
      setModalOpen(true);
      try {
        const resp = await axios.get(url, { responseType: 'text', transformResponse: [(d) => d] });
        setCurrentCsvData(resp.data);
        setModalContent(resp.data);
      } catch {
        setModalContent('error');
      }
      // For a session's stats.csv, also pull the sibling scoring_stats.csv (batting outcomes)
      if (name.toLowerCase() === 'stats.csv') {
        const dir = url.substring(0, url.lastIndexOf('/') + 1);
        try {
          const scoringResp = await axios.get(dir + 'scoring_stats.csv', {
            responseType: 'text',
            transformResponse: [(d) => d],
          });
          if (typeof scoringResp.data === 'string' && scoringResp.data.includes('Ball Number')) {
            setScoringCsvData(scoringResp.data);
          }
        } catch {
          /* no scoring_stats.csv in this session — scoreboard just stays hidden */
        }
      }
      return;
    } else if (
      ['doc', 'code'].includes(type) &&
      [
        'txt',
        'log',
        'json',
        'xml',
        'md',
        'yaml',
        'yml',
        'py',
        'js',
        'html',
        'css',
        'sh',
        'sql',
        'java',
        'cpp',
        'c',
        'go',
        'rs',
      ].includes(ext)
    ) {
      setModalView('text');
      setModalContent('loading');
      setModalOpen(true);
      try {
        const resp = await axios.get(url);
        const text = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data, null, 2);
        setModalContent(text);
      } catch {
        setModalContent('error');
      }
      return;
    } else if (ext === 'pdf') {
      setModalView('pdf');
      setModalContent(url);
    } else {
      setModalView('no-preview');
      setModalContent(name);
    }

    setModalOpen(true);
  }, []);

  // Open one ball from the session report in the usual pitch mapping view
  const openBall = useCallback(async (session, ball) => {
    const request = ++ballRequest.current;
    const dir = `${SERVER}/${session.path}/`;
    const targets = {};
    session.balls.forEach((b) => {
      targets[b.row] = { speed: b.set_speed, x: b.target_x, y: b.target_y };
    });
    setOpenedBall({ row: ball.row, targets });
    setCurrentFileUrl(dir + 'stats.csv');
    setModalTitle(`${session.label}, ball ${ball.ball}`);
    setCurrentCsvData(null);
    setScoringCsvData(null);
    setBulkMode(false);
    setModalView('csv-table');
    setModalContent('loading');
    setModalOpen(true);
    const getText = (file) =>
      axios.get(dir + file, { responseType: 'text', transformResponse: [(d) => d] }).then((resp) => resp.data);
    const [stats, scoring] = await Promise.allSettled([getText('stats.csv'), getText('scoring_stats.csv')]);
    if (request !== ballRequest.current) return; // closed, or another ball was opened meanwhile
    if (stats.status === 'rejected') {
      setModalContent('error');
      return;
    }
    if (scoring.status === 'fulfilled' && String(scoring.value).includes('Ball Number')) {
      setScoringCsvData(scoring.value);
    }
    setCurrentCsvData(stats.value);
    setModalContent(stats.value);
    setModalView('csv-pitchmap');
  }, []);

  // Close modal
  const closeModal = useCallback(() => {
    ballRequest.current++;
    setOpenedBall(null);
    setModalOpen(false);
    setCurrentCsvData(null);
    setScoringCsvData(null);
    setBulkMode(false);
    setModalView(null);
    setModalContent(null);
  }, []);

  // Download
  const downloadFile = useCallback(() => {
    if (!currentFileUrl) return;
    const a = document.createElement('a');
    a.href = currentFileUrl;
    a.download = '';
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }, [currentFileUrl]);

  const handleCsvUpload = useCallback(
    (event) => {
      const file = event.target.files[0];
      if (!file) return;
      handleCsvFileUpload(file);
      event.target.value = '';
    },
    [handleCsvFileUpload],
  );

  // Switch views for CSV
  const showPitchMapping = useCallback(() => {
    if (modalView === 'bulk-csv-table') {
      setModalView('bulk-view');
    } else if (currentCsvData) {
      setModalView('csv-pitchmap');
      setModalContent(currentCsvData);
    }
  }, [modalView, currentCsvData]);

  const showCsvTable = useCallback(() => {
    if (modalView === 'bulk-view') {
      setModalView('bulk-csv-table');
    } else if (currentCsvData) {
      setModalView('csv-table');
      setModalContent(currentCsvData);
    }
  }, [modalView, currentCsvData]);

  const showBulkCsvTable = useCallback(() => {
    const firstChecked = bulkCsvFiles.find((f) => f.checked);
    if (!firstChecked) return;
    setActiveBulkIndex(bulkCsvFiles.indexOf(firstChecked));
    setCurrentCsvData(firstChecked.data);
    setModalView('bulk-csv-table');
  }, [bulkCsvFiles]);

  // Session report
  const handleGenerateReport = useCallback(() => {
    const csv = generateSessionReportCSV(bulkMode, bulkCsvFiles, currentCsvData, modalTitle);
    if (csv) downloadCSV(csv, 'pitching_validation_report.csv');
  }, [bulkMode, bulkCsvFiles, currentCsvData, modalTitle]);

  // Bulk upload
  const openBulkUploadModal = useCallback(() => {
    setBulkCsvFiles([]);
    setBulkMode(true);
    setCurrentFileUrl('');
    setModalTitle('Bulk CSV Upload');
    setModalView('bulk-upload');
    setModalContent(null);
    setModalOpen(true);
  }, []);

  const addBulkFiles = useCallback((fileList) => {
    const files = Array.from(fileList);

    files.forEach((file) => {
      // Check for duplicates using current state via functional update
      setBulkCsvFiles((prev) => {
        if (prev.some((f) => f.name === file.name)) return prev;
        // Read file outside state updater
        const reader = new FileReader();
        reader.onload = (e) => {
          setBulkCsvFiles((prev2) => [...prev2, { name: file.name, data: e.target.result, checked: true }]);
        };
        reader.readAsText(file);
        return prev;
      });
    });
  }, []);

  const toggleBulkFile = useCallback((index, checked) => {
    setBulkCsvFiles((prev) => prev.map((f, i) => (i === index ? { ...f, checked } : f)));
  }, []);

  const toggleBulkSelectAll = useCallback((checked) => {
    setBulkCsvFiles((prev) => prev.map((f) => ({ ...f, checked })));
  }, []);

  const removeBulkFile = useCallback((index) => {
    setBulkCsvFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const startBulkView = useCallback(() => {
    if (bulkCsvFiles.length === 0) return;
    setModalView('bulk-view');
    setActiveBulkIndex(0);
    const file = bulkCsvFiles[0];
    setCurrentCsvData(file.data);
    setCurrentFileUrl('');
  }, [bulkCsvFiles]);

  const selectBulkCsv = useCallback(
    (index) => {
      setActiveBulkIndex(index);
      const file = bulkCsvFiles[index];
      if (file) {
        setCurrentCsvData(file.data);
        setCurrentFileUrl('');
      }
    },
    [bulkCsvFiles],
  );

  const toggleBulkFileCheck = useCallback((index, checked) => {
    setBulkCsvFiles((prev) => prev.map((f, i) => (i === index ? { ...f, checked } : f)));
  }, []);

  const handleBulkReport = useCallback(() => {
    const csv = generateBulkReportCSV(bulkCsvFiles);
    if (csv) downloadCSV(csv, 'pitching_validation_report.csv');
  }, [bulkCsvFiles]);

  // Compute modal button visibility
  const showPitchMapBtn =
    (modalView === 'csv-table' && currentCsvData && currentCsvData !== 'loading') || modalView === 'bulk-csv-table';
  const showCsvTableBtn = modalView === 'csv-pitchmap' || modalView === 'bulk-view';
  const showReportBtn = modalView === 'csv-pitchmap' || modalView === 'bulk-view' || modalView === 'bulk-csv-table';
  const showDownloadBtn =
    !bulkMode &&
    modalView !== 'bulk-upload' &&
    modalView !== 'bulk-view' &&
    modalView !== 'bulk-csv-table' &&
    currentFileUrl;

  const checkedCount = bulkCsvFiles.filter((f) => f.checked).length;
  const reportBtnLabel =
    modalView === 'bulk-view' || modalView === 'bulk-csv-table'
      ? `Generate Report (${checkedCount})`
      : 'Generate Report';
  const reportBtnDisabled = (modalView === 'bulk-view' || modalView === 'bulk-csv-table') && checkedCount === 0;

  // Build bulk tabs title content
  const bulkTitleContent =
    modalView === 'bulk-view' || modalView === 'bulk-csv-table' ? (
      <span
        style={{ display: 'flex', gap: 6, alignItems: 'center', overflowX: 'auto', maxWidth: '100%', paddingBottom: 4 }}
      >
        {bulkCsvFiles.map((file, i) => {
          const shortName = file.name.length > 25 ? file.name.substring(0, 22) + '...' : file.name;
          return (
            <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={file.checked}
                onChange={(e) => {
                  e.stopPropagation();
                  toggleBulkFileCheck(i, !file.checked);
                }}
                style={{ width: 14, height: 14, cursor: 'pointer', accentColor: 'var(--accent)' }}
              />
              <button
                className={`bulk-tab ${i === activeBulkIndex ? 'active' : ''}`}
                onClick={() => selectBulkCsv(i)}
                title={file.name}
              >
                {shortName}
              </button>
            </span>
          );
        })}
      </span>
    ) : null;

  // Render modal body content
  const renderModalBody = () => {
    switch (modalView) {
      case 'image':
        return (
          <img
            src={modalContent}
            alt={modalTitle}
            onError={(e) => {
              e.target.outerHTML = '<div class="no-preview">Failed to load image</div>';
            }}
          />
        );

      case 'video':
        return (
          <video controls autoPlay>
            <source
              src={modalContent.url}
              type={`video/${modalContent.ext === 'mkv' ? 'x-matroska' : modalContent.ext}`}
            />
            Your browser does not support this video format.
          </video>
        );

      case 'audio':
        return (
          <div style={{ padding: 40, textAlign: 'center' }}>
            <Music size={60} style={{ marginBottom: 20, color: 'var(--doc)' }} />
            <audio controls autoPlay src={modalContent} style={{ width: '100%', maxWidth: 400 }}>
              Your browser does not support audio playback.
            </audio>
          </div>
        );

      case 'csv-table':
        if (modalContent === 'loading') {
          return (
            <div className="no-preview">
              <div className="spinner" />
              <p style={{ marginTop: 12 }}>Loading CSV...</p>
            </div>
          );
        }
        if (modalContent === 'error') {
          return <div className="no-preview">Failed to load CSV file</div>;
        }
        return <CSVTable csvText={modalContent} />;

      case 'csv-pitchmap':
        return (
          <PitchMapping
            csvText={modalContent}
            scoringCsvText={scoringCsvData}
            initialIndex={openedBall?.row ?? null}
            ballTargets={openedBall?.targets ?? null}
          />
        );

      case 'text':
        if (modalContent === 'loading') {
          return (
            <div className="no-preview">
              <div className="spinner" />
              <p style={{ marginTop: 12 }}>Loading text content...</p>
            </div>
          );
        }
        if (modalContent === 'error') {
          return <div className="no-preview">Failed to load file content</div>;
        }
        return (
          <pre
            style={{
              background: 'var(--bg)',
              padding: 16,
              borderRadius: 8,
              overflow: 'auto',
              maxHeight: '70vh',
              maxWidth: '80vw',
              fontSize: 13,
              lineHeight: 1.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}
          >
            {modalContent}
          </pre>
        );

      case 'pdf':
        return <iframe src={modalContent} style={{ width: '80vw', height: '75vh', border: 'none', borderRadius: 8 }} />;

      case 'no-preview':
        return (
          <div className="no-preview">
            <p>
              <strong>{modalContent}</strong>
            </p>
            <p style={{ marginTop: 8 }}>No preview available for this file type</p>
            <button
              onClick={downloadFile}
              className="primary-btn"
              style={{ marginTop: 16, display: 'inline-flex', alignItems: 'center', gap: 8 }}
            >
              <DownloadIcon size={16} /> Download File
            </button>
          </div>
        );

      case 'bulk-upload':
        return (
          <BulkUpload
            files={bulkCsvFiles}
            onToggleFile={toggleBulkFile}
            onToggleSelectAll={toggleBulkSelectAll}
            onRemoveFile={removeBulkFile}
            onAddFiles={addBulkFiles}
            onStartView={startBulkView}
            onGenerateReport={handleBulkReport}
            onTableView={showBulkCsvTable}
          />
        );

      case 'bulk-view':
        return (
          <div style={{ width: '100%', alignSelf: 'stretch' }}>
            {currentCsvData && <PitchMapping csvText={currentCsvData} />}
          </div>
        );

      case 'bulk-csv-table': {
        const activeFile = bulkCsvFiles[activeBulkIndex];
        return activeFile ? <CSVTable csvText={activeFile.data} /> : null;
      }

      default:
        return null;
    }
  };

  return (
    <>
      <Header
        currentPath={currentPath}
        onNavigate={navigate}
        onGoBack={goBack}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onCsvUpload={handleCsvUpload}
        onBulkUpload={openBulkUploadModal}
        reportOpen={reportOpen}
        onToggleReport={() => setReportOpen((open) => !open)}
      />

      {reportOpen && <SessionReport onOpenBall={openBall} />}

      <div hidden={reportOpen}>
        <Toolbar dirs={dirs} files={files} viewMode={viewMode} onSetView={setViewMode} />

        <div id="content" ref={contentRef}>
          {loading ? (
            <div className="status">
              <div className="spinner" />
              <div>{error ? 'Error' : 'Loading directory...'}</div>
            </div>
          ) : error ? (
            <div className="status">
              <AlertTriangle size={48} style={{ marginBottom: 16, color: 'var(--video)' }} />
              <div className="error">
                <p>
                  <strong>Failed to load directory</strong>
                </p>
                <p style={{ marginTop: 8 }}>{error}</p>
                <p style={{ marginTop: 16, fontSize: 13, color: 'var(--text-dim)' }}>
                  If you see a CORS error, serve this HTML from the same server
                  <br />
                  or configure the server to allow cross-origin requests.
                </p>
                <p style={{ marginTop: 12 }}>
                  <button
                    onClick={() => navigate(currentPath)}
                    style={{
                      background: 'var(--accent)',
                      color: '#fff',
                      border: 'none',
                      padding: '8px 20px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      fontSize: 14,
                    }}
                  >
                    Retry
                  </button>
                </p>
              </div>
            </div>
          ) : (
            <FileList
              items={filteredItems}
              viewMode={viewMode}
              currentPath={currentPath}
              sessionStats={sessionStats}
              onNavigate={navigate}
              onOpenFile={openFile}
            />
          )}
        </div>
      </div>

      <Modal
        isOpen={modalOpen}
        title={modalTitle}
        titleContent={bulkTitleContent}
        onClose={closeModal}
        showPitchMapBtn={showPitchMapBtn}
        showCsvTableBtn={showCsvTableBtn}
        showReportBtn={showReportBtn}
        showDownloadBtn={!!showDownloadBtn}
        reportBtnLabel={reportBtnLabel}
        reportBtnDisabled={reportBtnDisabled}
        onPitchMap={showPitchMapping}
        onCsvTable={showCsvTable}
        onReport={handleGenerateReport}
        onDownload={downloadFile}
      >
        {renderModalBody()}
      </Modal>
    </>
  );
}
