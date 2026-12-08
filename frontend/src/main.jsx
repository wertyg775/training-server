import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import ProjectsPage from './pages/ProjectsPage.jsx';
import TrainingJobsPage from './pages/TrainingJobsPage.jsx';
import ExecutionsPage from './pages/ExecutionsPage.jsx';
import OutputsPage from './pages/OutputsPage.jsx';
import TrainingRunPage from './pages/TrainingRunPage.jsx';
import MonitoringPage from './pages/MonitoringPage.jsx';

function App() {
  const [route, setRoute] = useState({ page: 'projects' });
  const onNavigate = (page, params) => setRoute({ page, params });
  if (route.page === 'training-jobs') return <TrainingJobsPage onNavigate={onNavigate} />;
  if (route.page === 'executions') return <ExecutionsPage onNavigate={onNavigate} />;
  if (route.page === 'outputs') return <OutputsPage onNavigate={onNavigate} />;
  if (route.page === 'monitoring') return <MonitoringPage onNavigate={onNavigate} />;
  if (route.page === 'training-run')
    return (
      <TrainingRunPage
        projectId={route.params?.projectId}
        jobId={route.params?.jobId}
        onNavigate={onNavigate}
      />
    );
  return <ProjectsPage onNavigate={onNavigate} />;
}

createRoot(document.getElementById('root')).render(<App />);
