import cf from '@openaddresses/cloudfriend';

export const NAMESPACE = 'TAK/Watchdog';
export const METRIC = 'CertificateDaysRemaining';

// Days remaining below which each certificate reported by the watchdog alarms
export const CERTIFICATES = {
    'connector': 14,
    'server': 60,
    'admin': 60,
    'federation': 60,
    'signing-ca': 180,
    'root-ca': 365
};

const Resources = {};

for (const [certificate, days] of Object.entries(CERTIFICATES)) {
    const id = certificate.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('');

    Resources[`CertificateAlarm${id}`] = {
        Type: 'AWS::CloudWatch::Alarm',
        Properties: {
            AlarmName: cf.join([cf.stackName, '-certificate-', certificate]),
            AlarmDescription: cf.join(['The ', certificate, ' certificate of ', cf.stackName, ' expires in under ', String(days), ' days']),
            Namespace: NAMESPACE,
            MetricName: METRIC,
            Dimensions: [{
                Name: 'Stack',
                Value: cf.stackName
            },{
                Name: 'Certificate',
                Value: certificate
            }],
            Statistic: 'Minimum',
            Period: 21600,
            EvaluationPeriods: 1,
            Threshold: days,
            ComparisonOperator: 'LessThanThreshold',
            TreatMissingData: 'missing',
            AlarmActions: [
                cf.join(['arn:', cf.partition, ':sns:', cf.region, ':', cf.accountId, ':tak-server-network-', cf.ref('Environment'), '-alarms'])
            ]
        }
    };
}

export default { Resources };
