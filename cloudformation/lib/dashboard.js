import cf from '@openaddresses/cloudfriend';
import { NAMESPACE, METRIC, CERTIFICATES } from './certificates.js';

const API = 'takserver-${AWS::StackName}-api';
const MESSAGING = 'takserver-${AWS::StackName}-messaging';

function search(namespace, filter, stat) {
    return `SUM(SEARCH('Namespace="${namespace}" ${filter}', '${stat}', 60))`;
}

function http(outcome) {
    return search(API, `MetricName="http.server.requests.count" outcome="${outcome}"`, 'Sum');
}

function heap(namespace) {
    return search(namespace, 'MetricName="jvm.memory.used.value" area="heap"', 'Average');
}

function targetGroup(name, label) {
    return ['AWS/NetworkELB', 'HealthyHostCount', 'TargetGroup', `\${${name}}`, 'LoadBalancer', '${LoadBalancerFullName}', { label, stat: 'Minimum', period: 60 }];
}

export default {
    Resources: {
        Dashboard: {
            Type: 'AWS::CloudWatch::Dashboard',
            Properties: {
                DashboardName: cf.sub('${AWS::StackName}-${AWS::Region}'),
                DashboardBody: cf.sub(JSON.stringify({
                    widgets: [{
                        type: 'metric',
                        x: 0,
                        y: 0,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'Connected clients',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                [MESSAGING, 'messaging.clients.connected.value', { label: 'connected', stat: 'Maximum', period: 60, yAxis: 'left' }],
                                [MESSAGING, 'client.connect.count', 'takserver', 'messaging', { label: 'connects', stat: 'Sum', period: 60, yAxis: 'right' }],
                                [MESSAGING, 'client.disconnect.count', 'takserver', 'messaging', { label: 'disconnects', stat: 'Sum', period: 60, yAxis: 'right' }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: {
                                left: { min: 0 },
                                right: { min: 0 }
                            }
                        }
                    }, {
                        type: 'metric',
                        x: 12,
                        y: 0,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'Messages',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                [MESSAGING, 'message.read.count', 'takserver', 'messaging', { label: 'read', stat: 'Sum', period: 60 }],
                                [MESSAGING, 'message.write.count', 'takserver', 'messaging', { label: 'written', stat: 'Sum', period: 60 }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0 } }
                        }
                    }, {
                        type: 'metric',
                        x: 0,
                        y: 6,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'Message write latency (ms)',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                [MESSAGING, 'message.write.latency-ms.avg', 'takserver', 'messaging', { label: 'write avg', stat: 'Average', period: 60 }],
                                [MESSAGING, 'message.write.latency-ms.max', 'takserver', 'messaging', { label: 'write max', stat: 'Maximum', period: 60 }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0 } }
                        }
                    }, {
                        type: 'metric',
                        x: 12,
                        y: 6,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'HTTP status',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                [{ expression: http('SUCCESS'), label: '2xx', id: 'success' }],
                                [{ expression: http('REDIRECTION'), label: '3xx', id: 'redirection' }],
                                [{ expression: http('CLIENT_ERROR'), label: '4xx', id: 'client' }],
                                [{ expression: http('SERVER_ERROR'), label: '5xx', id: 'server' }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0 } }
                        }
                    }, {
                        type: 'metric',
                        x: 0,
                        y: 12,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'Load balancer connections',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                ['AWS/NetworkELB', 'ActiveFlowCount', 'LoadBalancer', '${LoadBalancerFullName}', { label: 'active', stat: 'Average', period: 60, yAxis: 'left' }],
                                ['.', 'NewFlowCount', '.', '.', { label: 'new', stat: 'Sum', period: 60, yAxis: 'right' }],
                                ['.', 'TCP_Target_Reset_Count', '.', '.', { label: 'target resets', stat: 'Sum', period: 60, yAxis: 'right' }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: {
                                left: { min: 0 },
                                right: { min: 0 }
                            }
                        }
                    }, {
                        type: 'metric',
                        x: 12,
                        y: 12,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'Healthy targets',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                targetGroup('TargetGroup8443', '8443'),
                                targetGroup('TargetGroup8446', '8446'),
                                targetGroup('TargetGroup8089', '8089'),
                                targetGroup('TargetGroup9001', '9001')
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0 } }
                        }
                    }, {
                        type: 'metric',
                        x: 0,
                        y: 18,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'CPU / Memory',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                ['AWS/ECS', 'CPUUtilization', 'ServiceName', '${ServiceName}', 'ClusterName', '${Cluster}', { label: 'task cpu', color: '#1f77b4', period: 60 }],
                                ['.', 'MemoryUtilization', '.', '.', '.', '.', { label: 'task memory', color: '#2ca02c', period: 60 }],
                                [API, 'process.cpu.usage.value', { id: 'apicpu', period: 60, visible: false }],
                                [MESSAGING, 'process.cpu.usage.value', { id: 'messagingcpu', period: 60, visible: false }],
                                [{ expression: 'apicpu * 100', label: 'api jvm cpu', id: 'apicpupct', color: '#ff7f0e' }],
                                [{ expression: 'messagingcpu * 100', label: 'messaging jvm cpu', id: 'messagingcpupct', color: '#9467bd' }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0, max: 110 } }
                        }
                    }, {
                        type: 'metric',
                        x: 12,
                        y: 18,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'JVM heap used',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                [{ expression: heap(API), label: 'api', id: 'apiheap' }],
                                [{ expression: heap(MESSAGING), label: 'messaging', id: 'messagingheap' }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0 } }
                        }
                    }, {
                        type: 'metric',
                        x: 0,
                        y: 24,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'Database connections',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                [API, 'hikaricp.connections.active.value', 'pool', 'HikariPool-1', { label: 'api active', stat: 'Maximum', period: 60 }],
                                [API, 'hikaricp.connections.pending.value', 'pool', 'HikariPool-1', { label: 'api pending', stat: 'Maximum', period: 60 }],
                                [MESSAGING, 'hikaricp.connections.active.value', 'pool', 'HikariPool-1', { label: 'messaging active', stat: 'Maximum', period: 60 }],
                                [MESSAGING, 'hikaricp.connections.pending.value', 'pool', 'HikariPool-1', { label: 'messaging pending', stat: 'Maximum', period: 60 }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0 } }
                        }
                    }, {
                        type: 'metric',
                        x: 12,
                        y: 24,
                        width: 12,
                        height: 6,
                        properties: {
                            title: 'Logged errors & warnings',
                            view: 'timeSeries',
                            stacked: false,
                            metrics: [
                                [API, 'logback.events.count', 'level', 'error', { label: 'api error', stat: 'Sum', period: 60 }],
                                [API, 'logback.events.count', 'level', 'warn', { label: 'api warn', stat: 'Sum', period: 60 }],
                                [MESSAGING, 'logback.events.count', 'level', 'error', { label: 'messaging error', stat: 'Sum', period: 60 }],
                                [MESSAGING, 'logback.events.count', 'level', 'warn', { label: 'messaging warn', stat: 'Sum', period: 60 }]
                            ],
                            region: '${AWS::Region}',
                            period: 300,
                            yAxis: { left: { min: 0 } }
                        }
                    }, {
                        type: 'metric',
                        x: 0,
                        y: 30,
                        width: 24,
                        height: 6,
                        properties: {
                            title: 'Certificate days remaining',
                            view: 'singleValue',
                            metrics: Object.keys(CERTIFICATES).map((certificate) => {
                                return [NAMESPACE, METRIC, 'Stack', '${AWS::StackName}', 'Certificate', certificate, { label: certificate, stat: 'Minimum', period: 21600 }];
                            }),
                            region: '${AWS::Region}',
                            period: 21600
                        }
                    }, {
                        type: 'log',
                        x: 0,
                        y: 36,
                        width: 24,
                        height: 6,
                        properties: {
                            title: 'Startup & Watchdog Failures',
                            query: `
                                SOURCE '$\{LogGroup}'
                                    | fields @timestamp, @message
                                    | sort @timestamp desc
                                    | filter @message like /^not ok - /
                                    | display @timestamp, @message, @logStream
                            `,
                            region: '${AWS::Region}',
                            stacked: false,
                            view: 'table'
                        }
                    }, {
                        type: 'log',
                        x: 0,
                        y: 42,
                        width: 24,
                        height: 6,
                        properties: {
                            title: 'Top Errors',
                            query: `
                                SOURCE '$\{LogGroup}'
                                    | filter @logStream like "$\{AWS::StackName}/takserver-" and @logStream not like "/takserver-api-access/"
                                    | parse @message /^\\S+ \\[[^\\]]*\\] +(?<level>[A-Z]+) +(?<logger>\\S+) - (?<detail>[^\\n]*)/
                                    | filter level = "ERROR"
                                    | stats count(*) as occurrences, latest(@timestamp) as last, latest(detail) as example by logger
                                    | sort occurrences desc
                                    | display occurrences, logger, fromMillis(last) as lastSeen, example
                            `,
                            region: '${AWS::Region}',
                            stacked: false,
                            view: 'table'
                        }
                    }, {
                        type: 'log',
                        x: 0,
                        y: 48,
                        width: 24,
                        height: 6,
                        properties: {
                            title: '5XX Requests',
                            query: `
                                SOURCE '$\{LogGroup}'
                                    | filter @logStream like "$\{AWS::StackName}/takserver-api-access/"
                                    | parse @message 'request: method=* uri="*" response: statuscode=* bytes=* duration=*(ms) client: remoteip=* user=* useragent="*"' as method, uri, statusCode, bytes, duration, remoteIp, user, userAgent
                                    | filter statusCode >= 500 and statusCode <= 599
                                    | stats count(*) as requests, latest(@timestamp) as last, max(duration) as maxDuration by statusCode, method, uri, user, remoteIp
                                    | sort requests desc
                                    | display requests, statusCode, method, uri, user, remoteIp, maxDuration, fromMillis(last) as lastSeen
                            `,
                            region: '${AWS::Region}',
                            stacked: false,
                            view: 'table'
                        }
                    }, {
                        type: 'log',
                        x: 0,
                        y: 54,
                        width: 24,
                        height: 6,
                        properties: {
                            title: 'Recent Errors',
                            query: `
                                SOURCE '$\{LogGroup}'
                                    | filter @logStream like "$\{AWS::StackName}/takserver-" and @logStream not like "/takserver-api-access/"
                                    | parse @message /^\\S+ \\[[^\\]]*\\] +(?<level>[A-Z]+) +(?<logger>\\S+) - /
                                    | filter level = "ERROR"
                                    | sort @timestamp desc
                                    | display @timestamp, @message, @logStream
                            `,
                            region: '${AWS::Region}',
                            stacked: false,
                            view: 'table'
                        }
                    }]
                }), {
                    LoadBalancerFullName: cf.select(1, cf.split('loadbalancer/', cf.importValue(cf.join(['tak-server-network-', cf.ref('Environment'), '-elb'])))),
                    TargetGroup8443: cf.getAtt('TargetGroup8443', 'TargetGroupFullName'),
                    TargetGroup8446: cf.getAtt('TargetGroup8446', 'TargetGroupFullName'),
                    TargetGroup8089: cf.getAtt('TargetGroup8089', 'TargetGroupFullName'),
                    TargetGroup9001: cf.getAtt('TargetGroup9001', 'TargetGroupFullName'),
                    LogGroup: cf.join(['tak-server-network-', cf.ref('Environment')]),
                    ServiceName: cf.getAtt('Service', 'Name'),
                    Cluster: cf.join(['tak-vpc-', cf.ref('Environment')])
                })
            }
        }
    }
};
